import { useLayoutEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  Citation,
  KnowledgeDiagnostics,
  KnowledgeDoc,
  KnowledgeTurn,
} from '@flowpilot/contracts'
import { BookOpen, X } from 'lucide-react'
import { api, ApiError } from './api'

// Paragraph numbers count only nonblank lines, even when one line spans many chunks.
function quotePosition(body: string, { ordinal, quote }: Citation) {
  let paragraph = 0
  for (const match of body.matchAll(/[^\n]+/g)) {
    if (!match[0].trim() || ++paragraph !== ordinal) continue
    const offset = match[0].indexOf(quote)
    return offset < 0 ? -1 : match.index! + offset
  }
  return -1
}

function highlight(text: string, quote: string, at = text.indexOf(quote)) {
  if (at < 0) return text
  return (
    <>
      {text.slice(0, at)}
      <mark>{quote}</mark>
      {text.slice(at + quote.length)}
    </>
  )
}

function FullText({ citation, close }: { citation: Citation; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const client = useQueryClient()
  const original = useQuery<{ body: string }>({
    queryKey: ['knowledge-source', citation.id],
    queryFn: async ({ signal }) => {
      try {
        return await api('/knowledge/' + citation.id, undefined, 'GET', signal)
      } catch (error) {
        if (error instanceof ApiError && [403, 404].includes(error.status)) {
          void client.invalidateQueries({ queryKey: ['knowledge'] })
          void client.invalidateQueries({ queryKey: ['knowledge-conversation'] })
        }
        throw error
      }
    },
    gcTime: 0,
  })
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  useLayoutEffect(() => {
    dialog.current?.querySelector('mark')?.scrollIntoView({ block: 'center' })
  }, [original.isFetching])
  return (
    <dialog
      className="draftDialog qaFullText"
      ref={dialog}
      aria-labelledby="qa-document"
      onCancel={close}
    >
      <header>
        <h2 id="qa-document">
          {citation.title} · 第 {citation.ordinal} 段
        </h2>
        <button aria-label="关闭全文" onClick={close}>
          <X size={20} />
        </button>
      </header>
      {original.isPending || original.isFetching ? (
        <p role="status">正在读取全文…</p>
      ) : original.isError ? (
        <p role="alert">
          暂时无法读取全文。
          <button className="clearFilters" onClick={() => void original.refetch()}>
            重试
          </button>
        </p>
      ) : (
        <div tabIndex={0}>
          {highlight(
            original.data.body,
            citation.quote,
            quotePosition(original.data.body, citation),
          )}
        </div>
      )}
    </dialog>
  )
}

function Evidence({ citation, number }: { citation: Citation; number?: number }) {
  const [viewing, setViewing] = useState(false)
  const { title, ordinal, passage, quote } = citation
  return (
    <div className="qaEvidence">
      {!number && <p>{quote}</p>}
      <details>
        <summary>
          {number && <span>[{number}] </span>}
          {title} · 第 {ordinal} 段
        </summary>
        <blockquote>{highlight(passage, quote)}</blockquote>
        <button onClick={() => setViewing(true)}>查看全文</button>
      </details>
      {viewing && <FullText citation={citation} close={() => setViewing(false)} />}
    </div>
  )
}

function PassageGroup({ label, citations }: { label: string; citations: Citation[] }) {
  if (!citations.length) return null
  return (
    <>
      <p className="qaPassageLabel">{label}</p>
      {citations.map((item, index) => (
        <Evidence key={item.id + index} citation={item} />
      ))}
    </>
  )
}

export function Passages({
  citations,
  documents,
}: {
  citations: Citation[]
  documents: Map<string, KnowledgeDoc>
}) {
  const cloud = citations.filter(({ id }) => documents.get(id)?.cloud)
  const local = citations.filter(({ id }) => documents.get(id)?.cloud === false)
  return (
    <>
      <PassageGroup label="云端原文" citations={cloud} />
      <PassageGroup label="本机原文" citations={local} />
    </>
  )
}

const callNames: Record<string, string> = {
  query: '向量检索',
  rerank: '重排',
  answer: '生成',
  verify: '核验',
  rewrite: '改写查询',
}
const callStatuses: Record<string, string> = {
  completed: '完成',
  failed: '失败',
  cancelled: '已取消',
  timeout: '超时',
}

function Diagnostics({ stats }: { stats: KnowledgeDiagnostics }) {
  return (
    <details className="qaDiagnostics">
      <summary>检索详情</summary>
      <div>
        <span>向量召回 {stats.vector}</span>
        <span>关键词召回 {stats.lexical}</span>
        <span>去重后 {stats.unique}</span>
        <span>生成材料 {stats.evidence} 段</span>
        <span>引用 {stats.references} 处</span>
        <span>检索 {stats.rounds} 轮</span>
        <span>总耗时 {stats.elapsedMs} ms</span>
      </div>
      {stats.calls.map((call, i) => (
        <div key={i}>
          <span>
            {callNames[call.kind] ?? call.kind} · {call.model}
          </span>
          <span>{callStatuses[call.status] ?? call.status}</span>
          <span>{call.elapsedMs} ms</span>
          <span>用量 {call.tokens === null ? '未知' : call.tokens + ' tokens'}</span>
        </div>
      ))}
    </details>
  )
}

export function Answer({
  turn,
  documents,
  admin,
}: {
  turn: KnowledgeTurn
  documents: Map<string, KnowledgeDoc>
  admin: boolean
}) {
  const scope = turn.documentId ? documents.get(turn.documentId)?.title : '全部可见文档'
  const { answer } = turn
  const inScope = ({ id }: Citation) =>
    documents.has(id) && (!turn.documentId || turn.documentId === id)
  const citations = turn.citations.filter(inScope)
  const local = turn.local?.filter(inScope) ?? []
  // A missing source changes reference indexes. Never attach a claim to a different passage.
  const unavailable =
    turn.unavailable ||
    !scope ||
    citations.length !== turn.citations.length ||
    local.length !== (turn.local?.length ?? 0) ||
    answer?.claims.some(
      ({ refs }) =>
        (answer.status === 'answered' && !refs.length) ||
        refs.some((ref) => !citations[ref - 1]),
    )
  const insufficient = answer
    ? answer.status === 'insufficient'
    : !citations.length && !local.length
  return (
    <article>
      <p className="qaQuestion">{turn.question}</p>
      <div className="qaSource">
        <BookOpen size={15} />
        {scope ?? '原文档不可用'}
      </div>
      {!answer && <Passages documents={documents} citations={citations} />}
      {unavailable ? (
        <p className="qaNote">部分引用已不可用，请重新提问。</p>
      ) : insufficient ? (
        <p>
          {local.length ? '云端文档' : '在当前范围内'}未找到依据，请补充活动名称或调整检索范围。
        </p>
      ) : (
        answer?.claims.map(({ text, refs }, i) => (
          <div
            className="qaClaim"
            role="group"
            aria-label={answer.status === 'clarify' ? '请补充信息' : '结论 ' + (i + 1)}
            key={i}
          >
            <p>{text}</p>
            {refs.map((ref) => (
              <Evidence key={ref} citation={citations[ref - 1]!} number={ref} />
            ))}
          </div>
        ))
      )}
      {!unavailable && <PassageGroup label="本机原文" citations={local} />}
      {admin && !unavailable && turn.diagnostics && <Diagnostics stats={turn.diagnostics} />}
    </article>
  )
}
