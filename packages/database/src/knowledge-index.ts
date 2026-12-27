import { setTimeout as delay } from 'node:timers/promises'
import type { DataSource, EntityManager } from 'typeorm'
import {
  embeddingBatchSize,
  recordRetrieval,
  RetrievalError,
  type Retrieval,
} from './dashscope'
import { features, passages } from './knowledge-text'

type Job = {
  id: string
  owner_id: string
  cloud: boolean
  replaces_id: string | null
  token: string
}

export function indexConcurrency() {
  const limit = Number(process.env.FLOWPILOT_INDEX_CONCURRENCY ?? 4)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 64)
    throw Error('FLOWPILOT_INDEX_CONCURRENCY 应为 1 到 64 的整数')
  return limit
}

async function claim(db: DataSource, cloud: boolean, limit: number): Promise<Job | undefined> {
  return db.transaction(async (tx) => {
    // Serialize only admission. Other workers never wait here for an external request.
    await tx.query('SELECT pg_advisory_xact_lock(157229,1)')
    await tx.query('DELETE FROM knowledge_index_leases WHERE expires_at<=now()')
    const [doc] = await tx.query(
      `SELECT id,owner_id,cloud,replaces_id FROM knowledge_docs d
       WHERE status IN ('pending','embedding','indexing') AND (NOT cloud OR $1)
         AND (SELECT count(*) FROM knowledge_index_leases)<$2
         AND NOT EXISTS (SELECT 1 FROM knowledge_index_leases WHERE document_id=d.id)
       ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`,
      [cloud, limit],
    )
    if (!doc) return
    const [lease] = await tx.query(
      "INSERT INTO knowledge_index_leases(document_id,expires_at) VALUES($1,now()+interval '1 minute') RETURNING token",
      [doc.id],
    )
    await tx.query(
      "UPDATE knowledge_docs SET status=CASE WHEN cloud THEN 'embedding' ELSE 'indexing' END,error=NULL WHERE id=$1",
      [doc.id],
    )
    await tx.query('DELETE FROM knowledge_chunks WHERE document_id=$1', [doc.id])
    return { ...doc, token: lease.token }
  })
}

// Each request times out after 15s. Renew before every attempt, including retries.
async function active(db: DataSource, job: Job) {
  const [, updated] = await db.query(
    `UPDATE knowledge_index_leases SET expires_at=now()+interval '1 minute'
     WHERE document_id=$1 AND token=$2 AND expires_at>now()`,
    [job.id, job.token],
  )
  return updated === 1
}

async function embed(db: DataSource, job: Job, provider: Retrieval, batch: string[]) {
  for (let attempt = 0; ; attempt++) {
    if (!(await active(db, job))) return
    try {
      return await provider.embed(batch, 'index', (call) =>
        recordRetrieval(db, job.owner_id, call),
      )
    } catch (err) {
      if (!(err instanceof RetrievalError && err.retryable) || attempt === 3) throw err
      await delay(250 * 2 ** attempt)
    }
  }
}

async function lockJob(tx: EntityManager, job: Job) {
  const [row] = await tx.query(
    `SELECT d.id FROM knowledge_docs d JOIN knowledge_index_leases l ON d.id=l.document_id
     WHERE d.id=$1 AND d.status IN ('embedding','indexing') AND l.token=$2 AND l.expires_at>now()
     FOR UPDATE OF d,l`,
    [job.id, job.token],
  )
  return !!row
}

async function writeBatch(
  db: DataSource,
  job: Job,
  offset: number,
  batch: string[],
  vectors: string[] | undefined,
  last: boolean,
) {
  const local = batch.map(features)
  return db.transaction(async (tx) => {
    if (!(await lockJob(tx, job))) return false
    await tx.query(
      `INSERT INTO knowledge_chunks(document_id,ordinal,passage,terms,embedding,embedding_v4)
       SELECT $1, $2::int+i, passage, to_tsvector('simple',terms), embedding::vector, cloud::vector
       FROM unnest($3::text[],$4::text[],$5::text[],$6::text[])
       WITH ORDINALITY AS chunks(passage,terms,embedding,cloud,i)`,
      [
        job.id,
        offset,
        batch,
        local.map((f) => f.terms.join(' ')),
        local.map((f) => f.vector),
        vectors ?? [],
      ],
    )
    if (last && job.cloud)
      await tx.query("UPDATE knowledge_docs SET status='indexing' WHERE id=$1", [job.id])
    return true
  })
}

async function finish(db: DataSource, job: Job, error?: string) {
  await db.transaction(async (tx) => {
    // Use the same lock order as the API before changing which version is visible.
    await tx.query('SELECT pg_advisory_xact_lock(157229,0)')
    if (!(await lockJob(tx, job))) return
    if (error) {
      await tx.query('DELETE FROM knowledge_chunks WHERE document_id=$1', [job.id])
      await tx.query("UPDATE knowledge_docs SET status='failed',error=$2 WHERE id=$1", [
        job.id,
        error,
      ])
      return
    }
    await tx.query("UPDATE knowledge_docs SET status='ready',replaces_id=NULL WHERE id=$1", [
      job.id,
    ])
    if (job.replaces_id) {
      const [, removed] = await tx.query(
        "DELETE FROM knowledge_docs WHERE id=$1 AND status='ready'",
        [job.replaces_id],
      )
      if (!removed) throw Error('原版本已失效')
    }
  })
}

export async function indexNextDocument(
  db: DataSource,
  provider?: Retrieval,
  limit = indexConcurrency(),
) {
  const job = await claim(db, !!provider, limit)
  if (!job) return false
  try {
    const [doc] = await db.query('SELECT body FROM knowledge_docs WHERE id=$1', [job.id])
    if (!doc) return true
    const parts = passages(doc.body)
    let part = parts.next()
    let offset = 0
    while (!part.done) {
      const batch = []
      while (!part.done && batch.length < embeddingBatchSize) {
        batch.push(part.value.passage)
        part = parts.next()
      }
      const vectors = job.cloud ? await embed(db, job, provider!, batch) : undefined
      if (job.cloud && !vectors) return true
      if (!job.cloud && !(await active(db, job))) return true
      if (!(await writeBatch(db, job, offset, batch, vectors, !!part.done))) return true
      offset += batch.length
    }
    await finish(db, job, offset ? undefined : '没有可索引的内容')
  } catch (err) {
    await finish(db, job, err instanceof RetrievalError ? err.reason : '索引写入失败，请重试')
  } finally {
    await db.query('DELETE FROM knowledge_index_leases WHERE token=$1', [job.token])
  }
  return true
}
