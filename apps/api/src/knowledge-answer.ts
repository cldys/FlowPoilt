import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common'
import type { DataSource, EntityManager } from 'typeorm'
import type {
  AiCall,
  Citation,
  KnowledgeAnswer,
  KnowledgeAsk,
  KnowledgeDiagnostics,
  KnowledgeStage,
} from '@flowpilot/contracts'
import {
  knowledgeEvidence,
  paragraphNumbers,
  retainsKnowledgeAccess,
  RetrievalError,
  visibleDocs,
  type Gateway,
  type Retrieval,
} from '@flowpilot/database'
import { generateKnowledge, rewriteKnowledge } from './knowledge-generation'

type Reader = Pick<EntityManager, 'query'>
export type Principal = { owner: string; admin: boolean; authSessionId: string }
export type Context = {
  history: { question: string; answer: string }[]
  dependencies: string[]
  anchors: Pick<Citation, 'id' | 'ordinal'>[]
}

// Document ids are version ids. Check even uncited inputs: a generated sentence may
// depend on a previous answer or on a passage used only to resolve ambiguity.
export async function checkSources(
  db: Reader,
  principal: Principal,
  dependencies: string[],
  lock = false,
) {
  const { owner, admin, authSessionId } = principal
  if (!(await retainsKnowledgeAccess(db, owner, admin, authSessionId)))
    throw new ForbiddenException()
  if (!dependencies.length) return
  const rows = await db.query(
    `SELECT id FROM knowledge_docs d WHERE ${visibleDocs} AND d.cloud AND d.status='ready'
     AND d.id=ANY($3::uuid[]) ${lock ? 'FOR SHARE' : ''}`,
    [owner, admin, dependencies],
  )
  if (rows.length !== dependencies.length) throw new UnprocessableEntityException()
}

export async function positions(db: Reader, owner: string, admin: boolean, hits: Citation[]) {
  if (!hits.length) return []
  const docs: { id: string; body: string }[] = await db.query(
    `SELECT id,body FROM knowledge_docs d WHERE ${visibleDocs} AND d.status='ready' AND id=ANY($3::uuid[])`,
    [owner, admin, hits.map((c) => c.id)],
  )
  const paragraphs = new Map(docs.map((d) => [d.id, paragraphNumbers(d.body)]))
  return hits.map(({ id, ordinal: chunk, passage, quote }) => {
    const ordinal = paragraphs.get(id)?.[chunk - 1]
    const start = passage.indexOf(quote)
    if (!ordinal || start < 0) throw new UnprocessableEntityException()
    return { id, chunk, ordinal, start, end: start + quote.length }
  })
}

export async function groundedAnswer(
  db: DataSource,
  principal: Principal,
  input: KnowledgeAsk,
  provider: Retrieval,
  gateway: Gateway,
  context: Context,
  stage: (value: KnowledgeStage) => void,
) {
  const { owner, admin, authSessionId } = principal
  const started = performance.now()
  const signal = AbortSignal.timeout(30000)
  const { question, documentId = null, sessionId } = input
  const dependencies = new Set(context.dependencies)
  const diagnostics: KnowledgeDiagnostics = {
    vector: 0,
    lexical: 0,
    unique: 0,
    evidence: 0,
    references: 0,
    rounds: 0,
    elapsedMs: 0,
    calls: [],
  }
  const log = async (c: AiCall) => {
    const kind = c.promptVersion.split('-')[1]!
    const tokens =
      c.inputTokens != null && c.outputTokens != null ? c.inputTokens + c.outputTokens : null
    diagnostics.calls.push({
      kind,
      model: c.model,
      elapsedMs: c.elapsedMs,
      tokens,
      status: c.status,
    })
    await db.query(
      `INSERT INTO knowledge_calls(id,owner_id,kind,model,provider_id,tokens,elapsed_ms,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        c.id,
        owner,
        kind,
        c.model,
        c.providerId,
        tokens,
        c.elapsedMs,
        c.status === 'completed' ? 'completed' : 'failed',
      ],
    )
  }
  const validate = async () => {
    if (sessionId) {
      const [last] = await db.query(
        'SELECT id FROM knowledge_turns WHERE owner_id=$1 AND session_id=$2 ORDER BY position DESC LIMIT 1',
        [owner, sessionId],
      )
      if (!last) throw new NotFoundException()
      if (last.id !== input.previousId) throw new ConflictException()
    }
    await checkSources(db, principal, [...dependencies])
  }
  const before = async (next: KnowledgeStage) => {
    await validate()
    signal.throwIfAborted()
    stage(next)
  }
  const result: { answer: KnowledgeAnswer; citations: Citation[]; local: Citation[] } = {
    answer: { status: 'insufficient', claims: [] },
    citations: [],
    local: [],
  }
  const generation = { gateway, question, signal, log }
  let query = question
  for (let round = 0; round < 2; round++) {
    if (documentId) dependencies.add(documentId)
    await validate()
    let recall
    try {
      recall = await knowledgeEvidence(db, owner, admin, query, provider, documentId, {
        authSessionId,
        anchors: context.anchors,
        signal,
        stage,
        onCall: ({ kind, model, elapsedMs, tokens, status }) =>
          diagnostics.calls.push({ kind, model, elapsedMs, tokens: tokens ?? null, status }),
      })
    } catch (error) {
      if (signal.aborted) throw new RetrievalError(true)
      throw error
    }
    for (const field of ['vector', 'lexical', 'unique'] as const)
      diagnostics[field] += recall[field]
    diagnostics.rounds++
    if (round === 0) result.local = recall.local
    const { evidence } = recall
    diagnostics.evidence += evidence.length
    for (const row of evidence) dependencies.add(row.id)
    try {
      if (evidence.length) {
        Object.assign(
          result,
          await generateKnowledge({
            ...generation,
            before,
            history: context.history,
            evidence,
          }),
        )
      }
      if (result.answer.status !== 'insufficient' || round === 1) break
      await before('retry')
      const rewrite = await rewriteKnowledge(generation)
      if (!rewrite || rewrite === question) break
      query = rewrite
    } catch (error) {
      if (error instanceof HttpException) throw error
      const snippets = [...evidence.slice(0, 5), ...result.local]
      const refs = await positions(db, owner, admin, snippets)
      await validate()
      throw new BadGatewayException({
        message: '回答生成或核对失败，请重试。可先查看相关原文。',
        passages: snippets.map(({ id, title, passage, quote }, i) => ({
          id,
          title,
          passage,
          quote,
          ordinal: refs[i]!.ordinal,
        })),
      })
    }
  }
  diagnostics.references = result.citations.length
  diagnostics.elapsedMs = Math.round(performance.now() - started)
  return { ...result, diagnostics, dependencies: [...dependencies] }
}
