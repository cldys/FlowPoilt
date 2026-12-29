import type { Citation } from '@flowpilot/contracts'
import type { DataSource } from 'typeorm'
import { knowledgeTitle, searchTerms } from './knowledge-text'

// Apply permissions before either retrieval branch. The same guard is used for direct links.
export const visibleDocs = "(d.visibility='public' OR ($2::boolean AND d.owner_id=$1))"
type Scope = [owner: string, admin: boolean, documentId: string | null]
type Source = Pick<Citation, 'id' | 'ordinal' | 'rerankScore'>
const cloudScope = `${visibleDocs} AND d.status='ready' AND d.cloud AND ($3::uuid IS NULL OR d.id=$3)`

// Only hash documents that contributed a candidate, once per document. Repeated passages
// in different sections or different editions must keep their separate locations.
const versions = `versions AS MATERIALIZED (
  SELECT d.id,d.title,d.visibility || encode(sha256(convert_to(d.body,'UTF8')),'hex') AS version
  FROM knowledge_docs d WHERE ${cloudScope} AND d.id IN (SELECT id FROM targets)
)`

type Passage = Pick<Citation, 'id' | 'ordinal' | 'passage'> & { version: string }
function key(row: Passage) {
  return row.version + ':' + row.ordinal
}

export async function cloudCandidates(
  db: DataSource,
  scope: Scope,
  question: string,
  embedding: string,
) {
  const terms = [...searchTerms(question)].slice(0, 100).join(' | ')
  const rows: (Passage & { lexical: boolean; semantic: boolean })[] = await db.query(
    `WITH visible AS NOT MATERIALIZED (
       SELECT d.id,c.ordinal,c.terms,c.embedding_v4
       FROM knowledge_docs d JOIN knowledge_chunks c ON c.document_id=d.id
       WHERE ${cloudScope}
     ), semantic AS (
       SELECT id,ordinal FROM visible WHERE embedding_v4 IS NOT NULL
       ORDER BY embedding_v4 <=> $4::vector,id,ordinal LIMIT 40
     ), lexical AS (
       SELECT id,ordinal FROM visible,to_tsquery('simple',NULLIF($5,'')) query
       WHERE terms @@ query ORDER BY ts_rank(terms,query) DESC,id,ordinal LIMIT 20
     ), targets AS (
       SELECT id,ordinal,s.id IS NOT NULL AS semantic,l.id IS NOT NULL AS lexical
       FROM semantic s FULL JOIN lexical l USING(id,ordinal)
     ), ${versions}
     SELECT t.*,v.version,c.passage FROM targets t JOIN versions v USING(id)
     JOIN knowledge_chunks c ON c.document_id=t.id AND c.ordinal=t.ordinal
     ORDER BY t.id,t.ordinal`,
    [...scope, embedding, terms],
  )
  // The same ID breaks ties in both searches. Keep its first occurrence so a
  // partially recalled copy does not split one document across several titles.
  const unique = new Map<string, Passage>()
  for (const row of rows) {
    if (!unique.has(key(row))) unique.set(key(row), row)
  }
  return {
    hits: [...unique.values()],
    vector: rows.filter((r) => r.semantic).length,
    lexical: rows.filter((r) => r.lexical).length,
  }
}

// Read exact locations again after reranking. Anchors can only supplement current
// results here, never affect the query or the documents sent to the reranker.
export async function evidenceContext(
  db: DataSource,
  scope: Scope,
  ranked: Source[],
  anchors: Source[],
) {
  const targets = [...ranked, ...anchors.slice(0, 2)]
  const rows: (Passage & { title: string; pos: number; main: boolean })[] = await db.query(
    `WITH targets AS (
       SELECT id,ordinal,i::int AS pos FROM unnest($4::uuid[],$5::int[])
       WITH ORDINALITY AS chunks(id,ordinal,i)
     ), ${versions}
     SELECT t.id,v.title,v.version,c.ordinal,c.passage,t.pos,c.ordinal=t.ordinal AS main
     FROM targets t JOIN versions v USING(id)
     JOIN knowledge_chunks center ON center.document_id=t.id AND center.ordinal=t.ordinal
     LEFT JOIN LATERAL (
       SELECT ordinal FROM knowledge_chunks
       WHERE document_id=t.id AND ordinal<=t.ordinal AND passage ~ '^[[:space:]]*#{1,6}[[:space:]]'
       ORDER BY ordinal DESC LIMIT 1
     ) heading ON true
     JOIN knowledge_chunks c ON c.document_id=t.id AND (
       c.ordinal=t.ordinal OR c.ordinal=heading.ordinal OR
       (c.ordinal=t.ordinal-1 AND heading.ordinal IS DISTINCT FROM t.ordinal) OR
       (c.ordinal=t.ordinal+1 AND c.passage !~ '^[[:space:]]*#{1,6}[[:space:]]') OR
       (heading.ordinal=t.ordinal AND c.ordinal BETWEEN t.ordinal+2 AND t.ordinal+3
         AND NOT EXISTS (SELECT 1 FROM knowledge_chunks h WHERE h.document_id=t.id
            AND h.ordinal BETWEEN t.ordinal+1 AND c.ordinal AND h.passage ~ '^[[:space:]]*#{1,6}[[:space:]]'))
     )
     ORDER BY CASE WHEN c.ordinal=t.ordinal THEN 0
                   WHEN heading.ordinal=t.ordinal THEN 1
                   WHEN c.ordinal=heading.ordinal THEN 2
                   WHEN t.pos>$6 THEN 3 ELSE 4 END,
              CASE WHEN heading.ordinal=t.ordinal THEN c.ordinal-t.ordinal ELSE 0 END,t.pos,c.ordinal`,
    [...scope, targets.map((t) => t.id), targets.map((t) => t.ordinal), ranked.length],
  )
  const evidence: Citation[] = []
  const seen = new Set<string>()
  let remaining = 6000
  for (const row of rows) {
    if (seen.has(key(row)) || row.passage.length > remaining) continue
    seen.add(key(row))
    const { id, ordinal, title, passage } = row
    const citation: Citation = {
      id,
      ordinal,
      title: knowledgeTitle(title),
      passage,
      quote: passage,
    }
    if (row.main && row.pos <= ranked.length)
      citation.rerankScore = ranked[row.pos - 1]!.rerankScore
    evidence.push(citation)
    remaining -= passage.length
    if (evidence.length === 16) break
  }
  return evidence
}
