import { randomUUID } from 'node:crypto'
import type { EntityManager } from 'typeorm'
type LocalGateway = { port: number; model: string; provider?: 'local' }
export type Gateway = LocalGateway | { provider: 'deepseek'; model: string }
export function deepSeekGateway(): Gateway {
  const model = process.env.DEEPSEEK_MODEL || 'deepseek-flash'
  if (!/^deepseek-[a-z0-9.-]{1,64}$/.test(model) || !process.env.DEEPSEEK_API_KEY?.trim())
    throw new Error('请检查 DeepSeek 服务端配置')
  return { provider: 'deepseek', model }
}
export function modelGateway(): Gateway | undefined {
  switch (process.env.FLOWPILOT_AI_PROVIDER) {
    case 'deepseek':
      return deepSeekGateway()
    case 'off':
      return
    case undefined:
    case 'local':
      return localGateway()
    default:
      throw new Error('未知的对话模型配置')
  }
}
export function localGateway(): LocalGateway | undefined {
  const port = Number(process.env.FLOWPILOT_MODEL_PORT)
  const model = process.env.FLOWPILOT_MODEL_NAME
  if (
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65535 &&
    model &&
    /^[\w./:-]{1,100}$/.test(model)
  )
    return { port, model }
}
type Call = {
  id: string
  model: string
  promptVersion: string
  attempt: number
  status: string
  elapsedMs: number
  providerId?: string
  inputTokens?: number
  outputTokens?: number
}
export type ModelRequest = {
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[]
  promptVersion: string
  attempt: number
  signal?: AbortSignal
  tool?: { name: string; description: string; parameters: object }
  json?: boolean
  onText?: (delta: string) => void
  log: (call: Call) => Promise<void>
}
export function recordCall(
  tx: EntityManager,
  owner: string,
  ref: { messageId: string } | { executionId: string; nodeId: string },
  c: Call,
) {
  return tx.query(
    `INSERT INTO ai_calls(id,owner_id,message_id,execution_id,node_id,attempt,model,prompt_version,status,elapsed_ms,provider_id,input_tokens,output_tokens)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      c.id,
      owner,
      'messageId' in ref ? ref.messageId : null,
      'executionId' in ref ? ref.executionId : null,
      'nodeId' in ref ? ref.nodeId : null,
      c.attempt,
      c.model,
      c.promptVersion,
      c.status,
      c.elapsedMs,
      c.providerId,
      c.inputTokens,
      c.outputTokens,
    ],
  )
}
function tokens(x: unknown) {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : undefined
}
// Fixed destinations only. Never attach cloud credentials to the loopback gateway.
export async function requestModel(gateway: Gateway, request: ModelRequest) {
  const start = performance.now()
  const call: Call = {
    id: randomUUID(),
    model: gateway.model,
    promptVersion: request.promptVersion,
    attempt: request.attempt,
    status: 'failed',
    elapsedMs: 0,
  }
  const preflight = request.promptVersion === 'preflight-v1'
  const composing = request.promptVersion === 'copilot-v3' || preflight
  const reviewing = request.promptVersion === 'review-v2'
  const timeout = AbortSignal.timeout(composing || reviewing ? 45000 : 15000)
  const signal = request.signal ? AbortSignal.any([timeout, request.signal]) : timeout
  let content = '',
    args = '',
    tool = '',
    complete = false,
    finish = '',
    size = 0
  try {
    const cloud = gateway.provider === 'deepseek'
    const url = cloud
      ? 'https://api.deepseek.com/chat/completions'
      : 'http://127.0.0.1:' + gateway.port + '/v1/chat/completions'
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Request-Id': call.id,
    }
    if (cloud) {
      const key = process.env.DEEPSEEK_API_KEY?.trim()
      if (!key) throw Error()
      headers.Authorization = 'Bearer ' + key
    }
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers,
      body: JSON.stringify({
        model: gateway.model,
        messages: request.messages,
        temperature: 0,
        ...(cloud
          ? {
              thinking: { type: 'disabled' },
              max_tokens: composing ? 8192 : request.tool || reviewing ? 2048 : 512,
            }
          : {}),
        stream: true,
        stream_options: { include_usage: true },
        ...(request.tool ? { tools: [{ type: 'function', function: request.tool }] } : {}),
        ...(request.json ? { response_format: { type: 'json_object' } } : {}),
      }),
    })
    if (!response.ok || !response.body) throw Error()
    let buffer = ''
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      signal.throwIfAborted()
      size += chunk.length
      // Structured preflight cases may span thousands of token-sized SSE frames.
      if (size > (preflight ? 2 * 1024 * 1024 : 262144)) throw Error()
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop()!
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') {
          complete = true
          break
        }
        const frame = JSON.parse(data)
        if (frame.error) throw Error()
        if (typeof frame.id === 'string' && /^[\w.:-]{1,128}$/.test(frame.id))
          call.providerId = frame.id
        if (frame.usage) {
          call.inputTokens = tokens(frame.usage.prompt_tokens)
          call.outputTokens = tokens(frame.usage.completion_tokens)
        }
        const choice = frame.choices?.[0]
        if (!choice) continue
        if (choice.finish_reason) finish = choice.finish_reason
        const delta = choice.delta
        if (delta?.content) {
          if (typeof delta.content !== 'string' || delta.content.includes('\0')) throw Error()
          content += delta.content
          request.onText?.(delta.content)
        }
        for (const part of delta?.tool_calls ?? []) {
          if (!request.tool || part.index !== 0) throw Error()
          tool += part.function?.name ?? ''
          args += part.function?.arguments ?? ''
        }
      }
      if (complete) break
    }
    if (
      !complete ||
      (!content.trim() && !tool) ||
      (tool
        ? tool !== request.tool?.name || finish !== 'tool_calls'
        : finish !== 'stop' || args)
    )
      throw Error()
    const proposal = tool ? JSON.parse(args) : undefined
    call.status = 'completed'
    return { content, proposal, call }
  } catch {
    call.status = request.signal?.aborted ? 'cancelled' : timeout.aborted ? 'timeout' : 'failed'
    throw Error('模型响应不可用或不完整')
  } finally {
    call.elapsedMs = Math.round(performance.now() - start)
    await request.log(call)
  }
}
