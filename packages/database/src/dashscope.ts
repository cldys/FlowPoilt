import { randomUUID } from 'node:crypto'
import type { DataSource } from 'typeorm'

const base = 'https://dashscope.aliyuncs.com'
const embedding = 'text-embedding-v4'
const ranking = 'qwen3-rerank'
type Kind = 'query' | 'index' | 'rerank'
type Call = {
  id: string
  kind: Kind
  model: string
  providerId?: string
  tokens?: number
  elapsedMs: number
  status: 'completed' | 'failed'
}
type Log = (c: Call) => Promise<void>
export class RetrievalError extends Error {
  constructor() {
    super('百炼检索服务暂时不可用')
  }
}
export async function recordRetrieval(db: Pick<DataSource, 'query'>, owner: string, c: Call) {
  await db.query(
    `INSERT INTO knowledge_calls(id,owner_id,kind,model,provider_id,tokens,elapsed_ms,status)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [c.id, owner, c.kind, c.model, c.providerId, c.tokens, c.elapsedMs, c.status],
  )
}

function validId(value: unknown) {
  return typeof value === 'string' && /^[\w.:-]{1,128}$/.test(value) ? value : undefined
}
async function request<T>(
  kind: Kind,
  body: object,
  parse: (data: unknown) => T,
  log: Log,
  signal?: AbortSignal,
) {
  const rerank = kind === 'rerank'
  const path = rerank
    ? '/api/v1/services/rerank/text-rerank/text-rerank'
    : '/compatible-mode/v1/embeddings'
  const start = performance.now()
  const call: Call = {
    id: randomUUID(),
    kind,
    model: rerank ? ranking : embedding,
    status: 'failed',
    elapsedMs: 0,
  }
  try {
    const key = process.env.DASHSCOPE_API_KEY?.trim()
    if (!key) throw new RetrievalError()
    const timeout = AbortSignal.timeout(15000)
    const response = await fetch(base + path, {
      method: 'POST',
      redirect: 'error',
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + key,
        'X-Request-Id': call.id,
      },
      body: JSON.stringify({ model: call.model, ...body }),
    })
    call.providerId = validId(response.headers.get('x-request-id'))
    if (!response.ok) throw new RetrievalError()
    const result = await response.json()
    call.providerId = validId(result.request_id ?? result.id) ?? call.providerId
    const tokens = result.usage?.total_tokens ?? result.usage?.input_tokens
    if (Number.isSafeInteger(tokens) && tokens >= 0 && tokens <= 2147483647)
      call.tokens = tokens
    const parsed = parse(rerank ? result.output?.results : result.data)
    call.status = 'completed'
    return parsed
  } catch {
    throw new RetrievalError()
  } finally {
    call.elapsedMs = Math.round(performance.now() - start)
    await log(call)
  }
}
function ordered(data: unknown, n: number) {
  if (
    !Array.isArray(data) ||
    data.length !== n ||
    new Set(data.map((r) => r.index)).size !== n ||
    data.some((r) => !Number.isInteger(r.index) || r.index < 0 || r.index >= n)
  )
    throw new RetrievalError()
  return data
}
export function dashScope() {
  if (
    !process.env.DASHSCOPE_API_KEY?.trim() ||
    !['cn-beijing', 'beijing'].includes(process.env.DASHSCOPE_REGION ?? 'cn-beijing')
  )
    throw Error('请核对百炼北京地域与服务端配置')
  return {
    async embed(input: string[], kind: 'index' | 'query', log: Log, signal?: AbortSignal) {
      const vectors: string[] = []
      for (let i = 0; i < input.length; i += 10) {
        const batch = input.slice(i, i + 10)
        const rows = await request(
          kind,
          { input: batch, dimensions: 512, encoding_format: 'float' },
          (data) =>
            ordered(data, batch.length)
              .sort((a, b) => a.index - b.index)
              .map(({ embedding: v }) => {
                if (
                  !Array.isArray(v) ||
                  v.length !== 512 ||
                  !v.every(Number.isFinite) ||
                  !v.some((x) => x !== 0)
                )
                  throw new RetrievalError()
                return JSON.stringify(v)
              }),
          log,
          signal,
        )
        vectors.push(...rows)
      }
      return vectors
    },
    rank(query: string, documents: string[], log: Log, signal?: AbortSignal) {
      return request(
        'rerank',
        {
          input: { query, documents },
          parameters: { top_n: documents.length, return_documents: false },
        },
        (data) =>
          ordered(data, documents.length)
            .map((r) => {
              if (!Number.isFinite(r.relevance_score)) throw new RetrievalError()
              return { index: r.index as number, score: r.relevance_score as number }
            })
            .sort((a, b) => b.score - a.score),
        log,
        signal,
      )
    },
  }
}
export type Retrieval = ReturnType<typeof dashScope>
export function retrievalProvider() {
  switch (process.env.FLOWPILOT_RETRIEVAL_PROVIDER) {
    case 'dashscope':
      return dashScope()
    case 'off':
      return
    case undefined:
      if (process.env.npm_lifecycle_event === 'dev' && process.env.DASHSCOPE_API_KEY?.trim())
        return dashScope()
      return
    default:
      throw Error('未知的检索模型配置')
  }
}
