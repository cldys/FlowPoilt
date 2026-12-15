import type { DataSource } from 'typeorm'
import { recordRetrieval, type Retrieval } from './dashscope'
import type { Citation } from '@flowpilot/contracts'

// Local feature hashing keeps documents on the host. Use identical Chinese bigrams at indexing and query time.
function features(text: string) {
  const normalized = text.normalize('NFKC').toLowerCase()
  const tokens = new Set<string>()
  for (const word of normalized.match(/[a-z0-9]{1,40}|[\p{Script=Han}]+/gu) ?? []) {
    if (!/\p{Script=Han}/u.test(word)) tokens.add(word)
    else {
      const chars = Array.from(word)
      for (let i = 1; i < chars.length; i++) tokens.add(chars[i - 1]! + chars[i]!)
    }
  }
  if (/券/.test(text)) tokens.add('礼券')
  if (/限领|只能领/.test(text)) tokens.add('限领')
  const vector = new Array<number>(384).fill(0)
  for (const token of tokens) {
    let hash = 2166136261
    for (const ch of token) hash = Math.imul(hash ^ ch.codePointAt(0)!, 16777619)
    const slot = (hash >>> 0) % 384
    vector[slot] = vector[slot]! + (hash < 0 ? -1 : 1)
  }
  return { terms: [...tokens], vector: JSON.stringify(vector) }
}
function passages(body: string) {
  const chunks: string[] = []
  for (const p of body.split(/\n+/)) {
    let block = ''
    for (const sentence of p.match(/[^。！？!?]+[。！？!?]?/gu) ?? []) {
      if (block && block.length + sentence.length > 380) {
        chunks.push(block)
        block = ''
      }
      block += sentence
      while (block.length > 480) {
        const cut = /[\uD800-\uDBFF]/.test(block[479]!) ? 479 : 480
        chunks.push(block.slice(0, cut))
        block = block.slice(cut)
      }
    }
    if (block.trim()) chunks.push(block)
  }
  if (!chunks.length || chunks.length > 300) throw Error('无可索引内容或分段过多')
  return chunks
}
export async function indexNextDocument(db: DataSource, provider?: Retrieval) {
  return db.transaction(async (tx) => {
    const [doc] = await tx.query(
      "SELECT id,body,owner_id,cloud FROM knowledge_docs WHERE status='pending' AND (NOT cloud OR $1) ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED",
      [!!provider],
    )
    if (!doc) return false
    const calls: Parameters<typeof recordRetrieval>[2][] = []
    await tx.query('SAVEPOINT indexing')
    try {
      const parts = passages(doc.body)
      const embeddings: string[] = doc.cloud
        ? await provider!.embed(parts, 'index', async (c) => {
            calls.push(c)
          })
        : []
      for (const [index, passage] of parts.entries()) {
        const f = features(passage)
        await tx.query(
          "INSERT INTO knowledge_chunks(document_id,ordinal,passage,terms,embedding,embedding_v4) VALUES($1,$2,$3,to_tsvector('simple',$4),$5::vector,$6::vector)",
          [doc.id, index + 1, passage, f.terms.join(' '), f.vector, embeddings[index] ?? null],
        )
      }
      await tx.query("UPDATE knowledge_docs SET status='ready' WHERE id=$1", [doc.id])
    } catch {
      await tx.query('ROLLBACK TO SAVEPOINT indexing')
      await tx.query("UPDATE knowledge_docs SET status='failed' WHERE id=$1", [doc.id])
    }
    for (const call of calls) await recordRetrieval(tx, doc.owner_id, call)
    return true
  })
}
// Apply permissions before either retrieval branch. The same guard is used for direct links.
export const visibleDocs = "(d.visibility='public' OR ($2::boolean AND d.owner_id=$1))"
export async function retrieve(
  db: DataSource,
  owner: string,
  admin: boolean,
  question: string,
  provider?: Retrieval,
  signal?: AbortSignal,
): Promise<Citation[]> {
  const q = features(question)
  if (!q.terms.length) return []
  type Hit = Omit<Citation, 'quote'>
  const rows: Hit[] = []
  // Old and local-only documents never go to a cloud model, even after enabling it.
  const hasCloud =
    provider &&
    (
      await db.query(
        `SELECT 1 FROM knowledge_docs d WHERE ${visibleDocs} AND d.cloud AND d.status='ready' LIMIT 1`,
        [owner, admin],
      )
    ).length > 0
  const log = (call: Parameters<typeof recordRetrieval>[2]) => recordRetrieval(db, owner, call)
  for (const cloud of hasCloud ? [true, false] : [false]) {
    const vector = cloud
      ? (await provider!.embed([question], 'query', log, signal))[0]
      : q.vector
    const hits: Hit[] = await db.query(
      `
 WITH visible AS MATERIALIZED (
 SELECT d.id,d.title,c.ordinal,c.passage,c.terms,${cloud ? 'c.embedding_v4' : 'c.embedding'} AS embedding FROM knowledge_docs d
 JOIN knowledge_chunks c ON c.document_id=d.id WHERE ${visibleDocs} AND d.status='ready'
 AND ($5::boolean IS NULL OR d.cloud=$5)
 ), lexical AS (
 SELECT id,ordinal,ts_rank(terms,query) AS score FROM visible,to_tsquery('simple',$3) query
 WHERE terms @@ query ORDER BY score DESC,id,ordinal LIMIT 20
 ), semantic AS (
 SELECT id,ordinal,1-(embedding <=> $4::vector) AS similarity FROM visible
 ORDER BY embedding <=> $4::vector,id,ordinal LIMIT 20
 )
 SELECT v.id,v.title,v.ordinal,v.passage FROM visible v LEFT JOIN lexical l USING(id,ordinal) LEFT JOIN semantic s USING(id,ordinal)
 WHERE l.id IS NOT NULL OR s.similarity>0.15
 ORDER BY COALESCE(l.score,0)+COALESCE(s.similarity,0) DESC,v.id,v.ordinal`,
      [owner, admin, q.terms.slice(0, 100).join(' | '), vector, hasCloud ? cloud : null],
    )
    if (cloud && hits.length) {
      const ranked = await provider!.rank(
        question,
        hits.map((h) => h.passage),
        log,
        signal,
      )
      for (const r of ranked) rows.push({ ...hits[r.index]!, rerankScore: r.score })
    } else rows.push(...hits)
  }
  const results: Citation[] = []
  const topic = question.replace(
    /请问|请|根据|知识库|文档|是什么|什么|多少|有没有|有哪些|如何|是否|是多少|是|吗|呢|的|[？?，。\s]/g,
    '',
  )
  const reward = /券/.test(topic) && /金额|面额|几元|多大|赠券|送券|多少/.test(question)
  // A generic coupon match is insufficient evidence for a different campaign.
  const campaign = topic.replace(
    /(?:赠送|赠|发放|发|送)?(?:优惠)?券|金额|面额|几元|多大|奖励|活动|规则|价值|多少钱|元/g,
    '',
  )
  const terms = features(topic).terms
  for (const row of rows) {
    const sentences = row.passage.match(/[^。！？!?]+[。！？!?]?/gu) ?? []
    const quote = sentences.find((s) => {
      if (reward)
        return (
          (!campaign || row.title.includes(campaign) || row.passage.includes(campaign)) &&
          /\d+\s*元(?:优惠)?券/.test(s)
        )
      if (topic.length < 2) return false
      if (s.includes(topic)) return true
      const matches = features(s).terms
      return (
        terms.length >= 2 &&
        terms.filter((k) => matches.includes(k)).length / terms.length >= 0.75
      )
    })
    if (quote) results.push({ ...row, quote })
    if (results.length === 3) break
  }
  return results
}
