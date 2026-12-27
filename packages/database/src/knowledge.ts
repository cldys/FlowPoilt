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
  const paragraphs: number[] = []
  let paragraph = 0
  for (const p of body.split(/\n+/)) {
    if (p.trim()) paragraph++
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
    while (paragraphs.length < chunks.length) paragraphs.push(paragraph)
  }
  if (!chunks.length || chunks.length > 300) throw Error('无可索引内容或分段过多')
  return { chunks, paragraphs }
}
export function paragraphNumbers(body: string) {
  return passages(body).paragraphs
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
      const { chunks: parts } = passages(doc.body)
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

// Provider calls can outlive a role grant. Check again before reranking and saving.
export async function retainsKnowledgeAccess(db: DataSource, owner: string, admin: boolean) {
  const [access] = await db.query(
    `SELECT bool_or(permission_code='workflow:manage-own') AS allowed,
            bool_or(permission_code='admin:manage') AS admin
       FROM user_roles JOIN role_permissions USING(role_code) WHERE user_id=$1`,
    [owner],
  )
  return Boolean(access.allowed && (!admin || access.admin))
}
type Hit = Omit<Citation, 'quote'>
async function candidates(
  db: DataSource,
  owner: string,
  admin: boolean,
  question: string,
  provider?: Retrieval,
  signal?: AbortSignal,
  documentId: string | null = null,
): Promise<Hit[]> {
  const q = features(question)
  if (!q.terms.length) return []
  const rows: Hit[] = []
  // Old and local-only documents never go to a cloud model, even after enabling it.
  const hasCloud =
    provider &&
    (
      await db.query(
        `SELECT 1 FROM knowledge_docs d WHERE ${visibleDocs} AND d.cloud AND d.status='ready'
         AND ($3::uuid IS NULL OR d.id=$3) LIMIT 1`,
        [owner, admin, documentId],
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
 AND ($6::uuid IS NULL OR d.id=$6)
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
      [
        owner,
        admin,
        q.terms.slice(0, 100).join(' | '),
        vector,
        hasCloud ? cloud : null,
        documentId,
      ],
    )
    if (cloud && hits.length) {
      if (!(await retainsKnowledgeAccess(db, owner, admin))) return []
      const ranked = await provider!.rank(
        question,
        hits.map((h) => h.passage),
        log,
        signal,
      )
      for (const r of ranked) rows.push({ ...hits[r.index]!, rerankScore: r.score })
    } else rows.push(...hits)
  }
  return rows
}
export async function retrieve(
  db: DataSource,
  owner: string,
  admin: boolean,
  question: string,
  provider?: Retrieval,
  signal?: AbortSignal,
): Promise<Citation[]> {
  const rows = await candidates(db, owner, admin, question, provider, signal)
  return selectQuotes(rows, question)
}
function selectQuotes(rows: Hit[], question: string, statementsOnly = false) {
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
      if (statementsOnly && /[?？]$/.test(s)) return false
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

const couponAmount =
  /\d+\s*元(?:优惠)?券|券(?:金额|面额)[^。]*\d|(?:赠券|送券|面额)(?:一张|为)?\s*\d+\s*元/

// Only answer a named property when the quoted sentence contains evidence for it.
// A semantic neighbour alone cannot establish a number, date or eligibility rule.
function parseQuestion(question: string) {
  const continuation = /^(?:那么|那|这个|该|它的?|还有|什么时候|何时)/
  const topic = question
    .replace(/^请问/, '')
    .replace(continuation, '')
    .replace(
      /什么时候|何时|(?:怎么|如何)计算|多少|多久|几天|几次|几张|几元|有哪些|有什么|什么|如何|是|的|吗|呢|[\s，。？?]/g,
      '',
    )
  const fields = [
    {
      name: /有效期(?:限)?|有效时间|到期时间/,
      evidence: /有效期|有效时间|到期|[天日月年]内有效/,
    },
    {
      name: /限领(?:次数)?|可以领|能领|领取次数/,
      evidence: /限领|只能领|最多(?:可)?领|每人(?:可)?领/,
    },
    { name: /门槛|消费条件|实付满/, evidence: /门槛|满\s*\d|实付[^。]*元/ },
    {
      name: /(?:赠送?|送)(?:优惠)?券|(?:优惠)?券(?:金额|面额)|面额/,
      evidence: couponAmount,
    },
    { name: /奖励|权益/, evidence: /\d+\s*元(?:优惠)?券|赠送|奖励|权益/ },
  ]
  const field = fields.find((f) => f.name.test(topic))
  if (!field) return { topic, followup: continuation.test(question) }
  const subject = topic
    .replace(field.name, '')
    .replace(/(?:赠送|赠|领取|发放|送)?(?:优惠)?券|每人|金额|面额|活动|规则/g, '')
  return { topic, followup: !subject, subject, evidence: field.evidence }
}

type Section = { ordinal: number; start: number; name: string }
type SectionFor = (row: Hit, quote: string) => Section | undefined

// The heading or offer preceding a clause may not itself be a search hit.
// Resolve these boundaries locally, including offers without a named campaign.
async function campaignSections(
  db: DataSource,
  owner: string,
  admin: boolean,
  rows: Hit[],
): Promise<SectionFor> {
  const sections: Pick<Hit, 'id' | 'ordinal' | 'passage'>[] = await db.query(
    `SELECT d.id,c.ordinal,c.passage FROM knowledge_docs d
    JOIN knowledge_chunks c ON c.document_id=d.id
    WHERE ${visibleDocs} AND d.status='ready' AND d.id=ANY($3::uuid[])
    AND (c.passage LIKE '%活动%' OR c.passage LIKE '%元%') ORDER BY c.ordinal`,
    [owner, admin, [...new Set(rows.map((r) => r.id))]],
  )
  const headings = new Map<string, Section[]>()
  for (const { id, ordinal, passage } of sections) {
    const list = headings.get(id) ?? []
    for (const match of passage.matchAll(/[^。！？!?]+[。！？!?]?/gu)) {
      const clause = match[0]
      const name = clause.match(/^\s*([\p{Script=Han}\w]{1,16}?)活动/u)?.[1]
      if (name && !/^(该|本|本次|这个|此次)$/.test(name))
        list.push({ ordinal, start: match.index, name })
      else if (couponAmount.test(clause))
        list.push({ ordinal, start: match.index, name: list.at(-1)?.name ?? '' })
    }
    headings.set(id, list)
  }
  return (row: Hit, quote: string) => {
    const list = headings.get(row.id) ?? []
    const start = row.passage.indexOf(quote)
    for (let i = list.length - 1; i >= 0; --i) {
      const h = list[i]!
      if (h.ordinal < row.ordinal || (h.ordinal === row.ordinal && h.start <= start)) return h
    }
  }
}

export async function answerKnowledge(
  db: DataSource,
  owner: string,
  admin: boolean,
  question: string,
  provider: Retrieval | undefined,
  documentId: string | null,
  previous: Citation[],
  previousUnavailable = false,
): Promise<Citation[]> {
  const field = parseQuestion(question)
  const context = field.followup ? previous : []
  if (field.followup && previousUnavailable) return []
  const anchor = context[0]
  if (
    anchor &&
    (context.some((c) => c.id !== anchor.id) || (documentId && documentId !== anchor.id))
  )
    return []
  const rows = await candidates(
    db,
    owner,
    admin,
    question,
    provider,
    undefined,
    documentId ?? anchor?.id ?? null,
  )
  if (!rows.length) return []
  if (!field.evidence && !anchor) return selectQuotes(rows, field.topic, true)
  const section =
    anchor || field.subject ? await campaignSections(db, owner, admin, rows) : () => undefined
  const target = anchor && section(anchor, anchor.quote)
  if (context.some((c) => section(c, c.quote) !== target)) return []
  const matches = field.evidence
    ? propertyQuotes(rows, field.evidence, field.subject, section)
    : selectQuotes(rows, field.topic, true)
  if (!anchor) return matches.slice(0, 3)
  const related = matches.filter((c) => section(c, c.quote) === target)
  // Without a heading, separate paragraphs may describe different audiences.
  // Prefer the previous clause, and don't choose between conflicting sections.
  if (!target) {
    const same = related.filter((c) => c.ordinal === anchor.ordinal)
    if (same.length) return same.slice(0, 3)
    if (new Set(related.map((c) => c.ordinal)).size > 1) return []
  }
  return related.slice(0, 3)
}

function propertyQuotes(rows: Hit[], evidence: RegExp, subject: string, section: SectionFor) {
  const results: Citation[] = []
  for (const row of rows) {
    for (const quote of row.passage.match(/[^。！？!?]+[。！？!?]?/gu) ?? []) {
      if (!evidence.test(quote) || /[?？]$/.test(quote)) continue
      const name = section(row, quote)?.name
      if (subject && !(name || row.title).includes(subject) && !quote.includes(subject))
        continue
      results.push({ ...row, quote })
    }
  }
  return results
}
