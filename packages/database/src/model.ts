import { randomUUID } from 'node:crypto'
import type { AiCall, AiDiagnostics, AiErrorCode } from '@flowpilot/contracts'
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
      if (process.env.npm_lifecycle_event === 'dev' && process.env.DEEPSEEK_API_KEY?.trim())
        return deepSeekGateway()
      return localGateway()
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
export type ModelRequest = {
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[]
  promptVersion: string
  attempt: number
  signal?: AbortSignal
  tools?: { name: string; description: string; parameters: object }[]
  json?: boolean
  onText?: (delta: string) => void
  onToolName?: (name: string) => void
  onUnexpectedTool?: () => void
  log: (call: AiCall) => Promise<void>
}
export function recordCall(
  tx: EntityManager,
  owner: string,
  ref: { messageId: string } | { executionId: string; nodeId: string },
  c: AiCall,
) {
  return tx.query(
    `INSERT INTO ai_calls(id,owner_id,message_id,execution_id,node_id,attempt,model,prompt_version,status,elapsed_ms,provider_id,input_tokens,output_tokens,diagnostics)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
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
      c.diagnostics,
    ],
  )
}
function tokens(x: unknown) {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : undefined
}

class ModelError extends Error {
  constructor(readonly code: AiErrorCode) {
    super('模型响应不可用或不完整')
  }
}

function httpFailure(status: number): AiErrorCode {
  switch (status) {
    case 401:
      return 'authentication'
    case 402:
      return 'insufficient_balance'
    case 429:
      return 'rate_limit'
    case 408:
    case 504:
      return 'timeout'
    default:
      return 'provider_error'
  }
}

function finishReason(value: unknown): AiDiagnostics['finishReason'] {
  switch (value) {
    case 'stop':
    case 'length':
    case 'tool_calls':
    case 'content_filter':
    case 'insufficient_system_resource':
      return value
    default:
      return 'other'
  }
}

const contentLimit = 262144

function isObject(value: unknown) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function failureCode(error: unknown): AiErrorCode {
  if (error instanceof ModelError) return error.code
  if (
    error instanceof SyntaxError ||
    (error instanceof TypeError &&
      'code' in error &&
      error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA')
  )
    return 'invalid_response'
  return 'interrupted'
}

async function readStream(
  chunks: AsyncIterable<string>,
  request: ModelRequest,
  call: AiCall,
  diagnostics: AiDiagnostics,
  signal: AbortSignal,
  streamLimit: number,
) {
  let buffer = '',
    content = '',
    args = '',
    tool = '',
    sawTool = false,
    sawSse = false
  for await (const chunk of chunks) {
    signal.throwIfAborted()
    // SSE metadata repeats for every token. Budget the full stream separately from output.
    diagnostics.streamChars += chunk.length
    if (diagnostics.streamChars > streamLimit) throw new ModelError('stream_limit')
    const lines = (buffer + chunk).split('\n')
    buffer = lines.pop()!
    for (const line of lines) {
      if (line.startsWith(':')) sawSse = true
      if (!line.startsWith('data:')) continue
      sawSse = true
      const data = line.slice(5).trim()
      if (data === '[DONE]') {
        diagnostics.done = true
        break
      }
      const frame = JSON.parse(data)
      if (frame?.usage) {
        call.inputTokens = tokens(frame.usage.prompt_tokens) ?? call.inputTokens
        call.outputTokens = tokens(frame.usage.completion_tokens) ?? call.outputTokens
      }
      if (frame?.error) throw new ModelError('provider_error')
      if (typeof frame?.id === 'string' && /^[\w.:-]{1,128}$/.test(frame.id))
        call.providerId = frame.id
      if (frame?.usage && frame.choices === undefined) continue
      if (!Array.isArray(frame?.choices)) throw new ModelError('invalid_response')
      if (frame.choices.length === 0) continue
      const choice = frame.choices[0]
      if (
        diagnostics.finishReason ||
        frame.choices.length !== 1 ||
        !isObject(choice) ||
        (choice.index !== undefined && choice.index !== 0)
      )
        throw new ModelError('invalid_response')
      if (choice.finish_reason != null)
        diagnostics.finishReason = finishReason(choice.finish_reason)
      const delta = choice.delta
      if (delta != null && !isObject(delta)) throw new ModelError('invalid_response')
      const text = delta?.content ?? ''
      const parts = delta?.tool_calls ?? []
      if (typeof text !== 'string' || text.includes('\0') || !Array.isArray(parts))
        throw new ModelError('invalid_response')
      diagnostics.contentChars += text.length
      for (const part of parts) {
        const name = part?.function?.name ?? ''
        const fragment = part?.function?.arguments ?? ''
        if (part?.index !== 0) {
          if (typeof part?.index === 'number' && part.index > 0) request.onUnexpectedTool?.()
          throw new ModelError('invalid_response')
        }
        if (
          (part.function !== undefined && !isObject(part.function)) ||
          typeof name !== 'string' ||
          typeof fragment !== 'string'
        )
          throw new ModelError('invalid_response')
        // Let the assistant distinguish interrupted text from a completed
        // unauthorized action. Other consumers still reject tools immediately.
        if (!request.tools?.length && !request.onUnexpectedTool)
          throw new ModelError('invalid_response')
        sawTool = true
        tool += name
        args += fragment
        if (name && request.tools?.some((item) => item.name === tool))
          request.onToolName?.(tool)
      }
      if (diagnostics.contentChars + args.length > contentLimit)
        throw new ModelError('content_limit')
      if (text) {
        content += text
        request.onText?.(text)
      }
    }
    if (diagnostics.done) break
  }
  const finish = diagnostics.finishReason
  if (!sawSse && diagnostics.streamChars && !/^(?:data:|:)/.test(buffer))
    throw new ModelError('invalid_response')
  if (finish === 'length') throw new ModelError('output_limit')
  if (finish === 'insufficient_system_resource') throw new ModelError('provider_error')
  if (!diagnostics.done) throw new ModelError('interrupted')
  if (sawTool) {
    // A tool name may span several frames. An interrupted prefix isn't a tool choice.
    if (!request.tools?.some((item) => item.name === tool)) {
      if (tool) request.onUnexpectedTool?.()
      throw new ModelError('invalid_response')
    }
    if (finish !== 'tool_calls') throw new ModelError('invalid_response')
    return { content, toolCall: { name: tool, arguments: JSON.parse(args) as unknown } }
  }
  if (!content.trim() || finish !== 'stop') throw new ModelError('invalid_response')
  return { content, toolCall: undefined }
}

// Fixed destinations only. Never attach cloud credentials to the loopback gateway.
export async function requestModel(gateway: Gateway, request: ModelRequest) {
  const start = performance.now()
  const diagnostics: AiDiagnostics = { contentChars: 0, streamChars: 0, done: false }
  const call: AiCall = {
    id: randomUUID(),
    model: gateway.model,
    promptVersion: request.promptVersion,
    attempt: request.attempt,
    status: 'failed',
    elapsedMs: 0,
    diagnostics,
  }
  const preflight =
    request.promptVersion === 'preflight-v1' ||
    request.promptVersion === 'preflight-v2' ||
    request.promptVersion === 'preflight-v3' ||
    request.promptVersion === 'preflight-v4' ||
    request.promptVersion === 'preflight-v5' ||
    request.promptVersion === 'preflight-v6'
  const composing =
    request.promptVersion === 'copilot-v4' ||
    request.promptVersion === 'copilot-v5' ||
    preflight
  const auditing = request.promptVersion === 'flow-audit-v1'
  const knowledge =
    request.promptVersion === 'knowledge-answer-v1' ||
    request.promptVersion === 'knowledge-rewrite-v1' ||
    request.promptVersion === 'knowledge-verify-v1'
  const timeout = AbortSignal.timeout(composing || auditing ? 45000 : knowledge ? 30000 : 15000)
  const signal = request.signal ? AbortSignal.any([timeout, request.signal]) : timeout
  const streamLimit = composing ? 4 * 1024 * 1024 : auditing ? 1024 * 1024 : 262144
  try {
    signal.throwIfAborted()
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
      if (!key) throw new ModelError('authentication')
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
              max_tokens: knowledge
                ? 1000
                : composing
                  ? 8192
                  : request.tools?.length || auditing
                    ? 2048
                    : 512,
            }
          : {}),
        stream: true,
        stream_options: { include_usage: true },
        ...(request.tools?.length
          ? { tools: request.tools.map((tool) => ({ type: 'function', function: tool })) }
          : {}),
        ...(request.json ? { response_format: { type: 'json_object' } } : {}),
      }),
    })
    diagnostics.httpStatus = response.status
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new ModelError(httpFailure(response.status))
    }
    if (!response.body) throw new ModelError('invalid_response')
    const result = await readStream(
      response.body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true })),
      request,
      call,
      diagnostics,
      signal,
      streamLimit,
    )
    call.status = 'completed'
    return { ...result, call }
  } catch (error) {
    const code = request.signal?.aborted
      ? 'cancelled'
      : timeout.aborted
        ? 'timeout'
        : failureCode(error)
    diagnostics.errorCode = code
    call.status = code === 'cancelled' || code === 'timeout' ? code : 'failed'
    throw new ModelError(code)
  } finally {
    call.elapsedMs = Math.round(performance.now() - start)
    await request.log(call)
  }
}
