import { randomUUID } from 'node:crypto'
import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common'
import type { DataSource, EntityManager } from 'typeorm'
import type {
  Citation,
  KnowledgeAsk,
  KnowledgeConversation,
  KnowledgeTurn,
  KnowledgeStage,
} from '@flowpilot/contracts'
import {
  answerKnowledge,
  knowledgeTitle,
  type Gateway,
  visibleDocs,
  type Retrieval,
} from '@flowpilot/database'

import {
  groundedAnswer,
  positions,
  checkSources,
  type Context,
  type Principal,
} from './knowledge-answer'

type Reader = Pick<EntityManager, 'query'>
type Source = {
  id: string
  chunk: number
  ordinal: number
  start: number
  end: number
  local?: boolean
}
type Turn = {
  id: string
  question: string
  documentId: string | null
  count: number
  answer: KnowledgeTurn['answer']
  diagnostics: KnowledgeTurn['diagnostics']
  dependencies: string[] | null
  invalid: boolean
  sources: (Source & { title: string; passage: string })[]
}

// Read locations through today's permissions. Never return dependency ids to the client.
async function readTurns(
  db: Reader,
  owner: string,
  admin: boolean,
  id: string,
  recent = false,
) {
  const rows: Turn[] = await db.query(
    `SELECT t.id, t.question, t.document_id AS "documentId",t.answer,t.dependencies,
       CASE WHEN $2 THEN t.diagnostics END AS diagnostics,
       EXISTS(SELECT 1 FROM unnest(t.dependencies) AS dep(id)
         WHERE NOT EXISTS(SELECT 1 FROM knowledge_docs d WHERE d.id=dep.id
           AND ${visibleDocs} AND d.cloud AND d.status='ready')) AS invalid,
       jsonb_array_length(t.sources) AS count,
       ARRAY(SELECT ref || jsonb_build_object('title',d.title,'passage',c.passage)
         FROM jsonb_array_elements(t.sources) WITH ORDINALITY AS s(ref,idx)
         JOIN knowledge_docs d ON d.id=(ref->>'id')::uuid
         JOIN knowledge_chunks c ON c.document_id=d.id AND c.ordinal=(ref->>'chunk')::int
         WHERE ${visibleDocs} AND d.status='ready' ORDER BY idx) AS sources
     FROM knowledge_turns t WHERE t.owner_id=$1 AND t.session_id=$3
     ORDER BY t.position ${recent ? 'DESC LIMIT 3' : 'ASC'}`,
    [owner, admin, id],
  )
  if (!rows.length) throw new NotFoundException()
  return rows
}

function toTurn(row: Turn, useChunks = false): KnowledgeTurn {
  const { id, question, documentId, answer, sources, count, diagnostics } = row
  const unavailable = row.invalid || sources.length < count
  const turn: KnowledgeTurn = { id, question, documentId, unavailable, citations: [] }
  if (answer && unavailable) return turn
  if (answer) turn.answer = answer
  if (diagnostics) turn.diagnostics = diagnostics
  for (const { id, chunk, ordinal, title, passage, start, end, local } of sources) {
    const hits = local ? (turn.local ??= []) : turn.citations
    hits.push({
      id,
      title: knowledgeTitle(title),
      passage,
      ordinal: useChunks ? chunk : ordinal,
      quote: passage.slice(start, end),
    })
  }
  return turn
}

export async function conversation(
  db: Reader,
  owner: string,
  admin: boolean,
  id: string,
): Promise<KnowledgeConversation> {
  const rows = await readTurns(db, owner, admin, id)
  return { id, turns: rows.map((row) => toTurn(row)) }
}

function history(rows: Turn[], documentId: string | null) {
  const context: Context = { history: [], dependencies: [], anchors: [] }
  for (const row of rows) {
    const turn = toTurn(row, true)
    if (
      turn.documentId !== documentId ||
      turn.unavailable ||
      turn.local ||
      !turn.answer ||
      !row.dependencies?.length
    )
      break
    context.history.unshift({
      question: turn.question,
      answer: turn.answer.claims.map((c) => c.text).join('\n') || '本轮未找到依据。',
    })
    context.dependencies.push(...row.dependencies)
    context.anchors.push(...turn.citations)
  }
  return context
}

// Serialize only the short write with deletion. No locks are held during external calls.
async function lockSession(tx: EntityManager, owner: string, id: string) {
  const [first] = await tx.query(
    'SELECT id FROM knowledge_turns WHERE owner_id=$1 AND session_id=$2 AND position=1 FOR UPDATE',
    [owner, id],
  )
  if (!first) throw new NotFoundException()
}

export async function deleteConversation(db: DataSource, owner: string, id: string) {
  await db.transaction(async (tx) => {
    await lockSession(tx, owner, id)
    await tx.query('DELETE FROM knowledge_turns WHERE owner_id=$1 AND session_id=$2', [
      owner,
      id,
    ])
  })
}

async function replay(
  db: Reader,
  owner: string,
  input: KnowledgeAsk,
): Promise<string | undefined> {
  const [row] = await db.query(
    `SELECT t.session_id, t.question, t.document_id, p.id AS previous
     FROM knowledge_turns t LEFT JOIN knowledge_turns p
     ON p.owner_id=t.owner_id AND p.session_id=t.session_id AND p.position=t.position-1
     WHERE t.owner_id=$1 AND t.id=$2`,
    [owner, input.requestId],
  )
  if (!row) return
  if (
    row.question !== input.question ||
    row.document_id !== (input.documentId ?? null) ||
    row.previous !== (input.previousId ?? null) ||
    (input.sessionId && input.sessionId !== row.session_id)
  )
    throw new ConflictException()
  return row.session_id
}

export async function askKnowledge(
  db: DataSource,
  principal: Principal,
  input: KnowledgeAsk,
  provider?: Retrieval,
  gateway?: Gateway,
  stage: (value: KnowledgeStage) => void = () => {},
) {
  const { owner, admin } = principal
  const { question, sessionId, previousId, requestId, documentId = null } = input
  const existing = await replay(db, owner, input)
  if (existing) return conversation(db, owner, admin, existing)
  const rows = sessionId ? await readTurns(db, owner, admin, sessionId, true) : []
  const last = rows[0] && toTurn(rows[0], true)
  if (last?.id !== previousId) throw new ConflictException()
  const [scope] = await db.query(
    `SELECT bool_or(d.cloud) AS cloud FROM knowledge_docs d WHERE ${visibleDocs} AND status='ready'
      AND ($3::uuid IS NULL OR id=$3)`,
    [owner, admin, documentId],
  )
  if (documentId && scope.cloud === null) throw new UnprocessableEntityException()
  const context = last?.documentId === documentId ? last : undefined
  const generated =
    provider && scope.cloud && gateway?.provider === 'deepseek'
      ? await groundedAnswer(
          db,
          principal,
          input,
          provider,
          gateway,
          history(rows, documentId),
          stage,
        )
      : undefined
  const hits =
    generated?.citations ??
    (await answerKnowledge(
      db,
      owner,
      admin,
      question,
      provider,
      documentId,
      context?.citations ?? [],
      context && (context.unavailable || !context.citations.length),
      principal.authSessionId,
    ))
  const refs = await positions(db, owner, admin, [...hits, ...(generated?.local ?? [])])
  const sources = refs.map((r, i) => (i < hits.length ? r : { ...r, local: true }))
  const id = await db.transaction(async (tx) => {
    if (sessionId) await lockSession(tx, owner, sessionId)
    await checkSources(tx, principal, generated?.dependencies ?? [], true)
    const next = sessionId ?? randomUUID()
    const [saved] = await tx.query(
      `INSERT INTO knowledge_turns(owner_id,id,session_id,position,question,document_id,sources,answer,dependencies,diagnostics)
       VALUES($1,$2,$3,COALESCE((SELECT position FROM knowledge_turns WHERE owner_id=$1 AND session_id=$3 AND id=$4),0)+1,$5,$6,$7,$8,$9,$10)
       ON CONFLICT DO NOTHING RETURNING session_id`,
      [
        owner,
        requestId,
        next,
        previousId ?? null,
        question,
        documentId,
        JSON.stringify(sources),
        generated?.answer ?? null,
        generated?.dependencies ?? null,
        generated?.diagnostics ?? null,
      ],
    )
    if (saved) return next
    const duplicate = await replay(tx, owner, input)
    if (!duplicate) throw new ConflictException()
    return duplicate
  })
  return conversation(db, owner, admin, id)
}
