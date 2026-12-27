import { randomUUID } from 'node:crypto'
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common'
import type { DataSource, EntityManager } from 'typeorm'
import type { Citation, KnowledgeAsk, KnowledgeConversation } from '@flowpilot/contracts'
import {
  answerKnowledge,
  paragraphNumbers,
  retainsKnowledgeAccess,
  visibleDocs,
  type Retrieval,
} from '@flowpilot/database'

type Reader = Pick<EntityManager, 'query'>
type Source = {
  id: string
  chunk: number
  ordinal: number
  start: number
  end: number
}
type Turn = {
  id: string
  question: string
  documentId: string | null
  count: number
  sources: (Source & { title: string; passage: string })[]
}

// Store positions only. Read the original text through the same visibility gate as search.
export async function conversation(
  db: Reader,
  owner: string,
  admin: boolean,
  id: string,
  latestOnly = false,
): Promise<KnowledgeConversation> {
  const rows: Turn[] = await db.query(
    `SELECT t.id, t.question, t.document_id AS "documentId",
       jsonb_array_length(t.sources) AS count,
       ARRAY(SELECT ref || jsonb_build_object('title',d.title,'passage',c.passage)
         FROM jsonb_array_elements(t.sources) WITH ORDINALITY AS s(ref,idx)
         JOIN knowledge_docs d ON d.id=(ref->>'id')::uuid
         JOIN knowledge_chunks c ON c.document_id=d.id AND c.ordinal=(ref->>'chunk')::int
         WHERE ${visibleDocs} AND d.status='ready' ORDER BY idx) AS sources
     FROM knowledge_turns t WHERE t.owner_id=$1 AND t.session_id=$3
     ORDER BY t.position ${latestOnly ? 'DESC LIMIT 1' : 'ASC'}`,
    [owner, admin, id],
  )
  if (!rows.length) throw new NotFoundException()
  return {
    id,
    turns: rows.map(({ id, question, documentId, sources, count }) => ({
      id,
      question,
      documentId,
      unavailable: sources.length < count,
      citations: sources.map(({ id, chunk, ordinal, title, passage, start, end }) => ({
        id,
        title,
        passage,
        ordinal: latestOnly ? chunk : ordinal,
        quote: passage.slice(start, end),
      })),
    })),
  }
}

async function positions(db: Reader, owner: string, admin: boolean, hits: Citation[]) {
  if (!hits.length) return []
  const docs: { id: string; body: string }[] = await db.query(
    `SELECT id,body FROM knowledge_docs d WHERE ${visibleDocs} AND d.status='ready' AND id=ANY($3::uuid[])`,
    [owner, admin, hits.map((c) => c.id)],
  )
  const paragraphs = new Map(docs.map((d) => [d.id, paragraphNumbers(d.body)]))
  return hits.map(({ id, ordinal: chunk, passage, quote }): Source => {
    const ordinal = paragraphs.get(id)?.[chunk - 1]
    const start = passage.indexOf(quote)
    if (!ordinal || start < 0) throw new UnprocessableEntityException()
    return { id, chunk, ordinal, start, end: start + quote.length }
  })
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
  owner: string,
  admin: boolean,
  input: KnowledgeAsk,
  provider?: Retrieval,
) {
  const { question, sessionId, previousId, requestId, documentId = null } = input
  const existing = await replay(db, owner, input)
  if (existing) return conversation(db, owner, admin, existing)
  const last = sessionId
    ? (await conversation(db, owner, admin, sessionId, true)).turns[0]
    : undefined
  if (last?.id !== previousId) throw new ConflictException()
  if (documentId) {
    const [doc] = await db.query(
      `SELECT id FROM knowledge_docs d WHERE ${visibleDocs} AND id=$3 AND status='ready'`,
      [owner, admin, documentId],
    )
    if (!doc) throw new UnprocessableEntityException()
  }
  const context = last?.documentId === documentId ? last : undefined
  const hits = await answerKnowledge(
    db,
    owner,
    admin,
    question,
    provider,
    documentId,
    context?.citations ?? [],
    context && (context.unavailable || !context.citations.length),
  )
  if (!(await retainsKnowledgeAccess(db, owner, admin))) throw new ForbiddenException()
  const sources = await positions(db, owner, admin, hits)
  const id = await db.transaction(async (tx) => {
    if (sessionId) await lockSession(tx, owner, sessionId)
    const next = sessionId ?? randomUUID()
    const [saved] = await tx.query(
      `INSERT INTO knowledge_turns(owner_id,id,session_id,position,question,document_id,sources)
       VALUES($1,$2,$3,COALESCE((SELECT position FROM knowledge_turns WHERE owner_id=$1 AND session_id=$3 AND id=$4),0)+1,$5,$6,$7)
       ON CONFLICT DO NOTHING RETURNING session_id`,
      [
        owner,
        requestId,
        next,
        previousId ?? null,
        question,
        documentId,
        JSON.stringify(sources),
      ],
    )
    if (saved) return next
    const duplicate = await replay(tx, owner, input)
    if (!duplicate) throw new ConflictException()
    return duplicate
  })
  return conversation(db, owner, admin, id)
}
