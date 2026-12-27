import { useState } from 'react'
import { FileText, RotateCw, Trash2 } from 'lucide-react'
import type { KnowledgeDelete, KnowledgeDoc } from '@flowpilot/contracts'
import { api, ApiError } from './api'
import { DeleteDialog } from './knowledge-delete'

const statusLabels = {
  pending: '排队中',
  embedding: 'Embedding 中',
  indexing: '建立索引中',
  ready: '可检索',
  failed: '处理失败',
}

const date = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'short',
  timeStyle: 'medium',
  hour12: false,
})
function time(createdAt: string) {
  return date.format(new Date(createdAt))
}

function groupBatches(documents: KnowledgeDoc[]) {
  const batches = new Map<string, KnowledgeDoc[]>()
  for (const doc of documents) {
    if (!doc.batchId) continue
    const batch = batches.get(doc.batchId)
    if (batch) batch.push(doc)
    else batches.set(doc.batchId, [doc])
  }
  return batches
}

type Props = {
  initialBatch?: string
  documents: KnowledgeDoc[]
  manage: boolean
  cloudEnabled: boolean
  refresh: () => void
}

export function DocumentList({
  initialBatch,
  documents,
  manage,
  cloudEnabled,
  refresh,
}: Props) {
  const [selection, setSelection] = useState(initialBatch)
  const [filter, setFilter] = useState<'all' | 'batch' | 'failed'>('all')
  const [target, setDeleting] = useState<KnowledgeDelete & { id: string; title: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const batches = groupBatches(documents)
  const batchId = selection && batches.has(selection) ? selection : batches.keys().next().value
  const batch = batchId && batches.get(batchId)
  const failed = batch ? batch.filter((doc) => doc.status === 'failed') : []
  const ready = batch ? batch.filter((doc) => doc.status === 'ready').length : 0
  const pending = batch ? batch.filter((doc) => doc.status === 'pending').length : 0
  const done = ready + failed.length
  const showFailed = filter === 'failed' && failed.length > 0
  const rows = manage && batch && filter !== 'all' ? (showFailed ? failed : batch) : documents
  const originals = new Map(documents.map((doc) => [doc.replacesId, doc.id]))

  async function act(path: string, method: 'DELETE' | 'POST', expected?: KnowledgeDelete) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await api('/knowledge/' + path, expected, method)
      setDeleting(undefined)
      refresh()
    } catch (e) {
      const failure = e instanceof ApiError ? e : undefined
      setError(
        failure?.detail ||
          (method === 'DELETE' ? '删除失败，请重试。' : '重试失败，请稍后再试。'),
      )
      if (failure && [403, 404, 409].includes(failure.status)) {
        setDeleting(undefined)
        refresh()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {manage && batch && (
        <div className="knowledgeBatch">
          <div>
            <label>
              导入批次
              <select
                value={batchId}
                disabled={busy}
                onChange={(e) => {
                  setSelection(e.target.value)
                  setFilter('batch')
                  setError('')
                }}
              >
                {Array.from(batches, ([id, docs]) => (
                  <option key={id} value={id}>
                    {time(docs[0]!.createdAt)} · {docs.length} 篇
                  </option>
                ))}
              </select>
            </label>
            <span>
              {done} / {batch.length} 已处理
            </span>
          </div>
          <progress value={done} max={batch.length} aria-label="批次进度" />
          <div role="status">
            <span>排队 {pending}</span>
            <span>处理中 {batch.length - done - pending}</span>
            <span>可检索 {ready}</span>
            <span data-error={!!failed.length}>失败 {failed.length}</span>
          </div>
          <div>
            <button onClick={() => setFilter(filter === 'all' ? 'batch' : 'all')}>
              {filter === 'all' ? '查看本批' : '查看全部文档'}
            </button>
            {failed.length > 0 && (
              <>
                <button onClick={() => setFilter(showFailed ? 'batch' : 'failed')}>
                  {showFailed ? '查看本批' : '查看失败项'}
                </button>
                <button
                  disabled={busy || !cloudEnabled}
                  onClick={() => void act('imports/' + batchId + '/retry', 'POST')}
                >
                  <RotateCw size={14} />
                  重试本批失败项
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {error && !target && (
        <p role="alert" className="documentError">
          {error}
        </p>
      )}
      {rows.map((doc) => (
        <article className="row" key={doc.id}>
          <span className="itemIcon">
            <FileText size={19} />
          </span>
          <div className="documentInfo">
            <b>{doc.title}</b>
            {doc.replacesId ? <em>新版</em> : originals.has(doc.id) && <em>原版</em>}
            <p>
              <time dateTime={doc.createdAt}>{time(doc.createdAt)}</time> ·{' '}
              {doc.visibility === 'public' ? '工作区公开' : '仅自己'} ·{' '}
              {doc.cloud ? '百炼' : '本地'}
            </p>
            {doc.status === 'failed' && doc.error && (
              <p className="documentError">{doc.error}</p>
            )}
          </div>
          <span className="documentState" data-status={doc.status}>
            {statusLabels[doc.status]}
          </span>
          {manage && (
            <div className="documentActions">
              {doc.status === 'failed' && (
                <button
                  disabled={busy || (doc.cloud && !cloudEnabled)}
                  aria-label={'重试 ' + doc.title}
                  title="重试"
                  onClick={() => void act(doc.id + '/retry', 'POST')}
                >
                  <RotateCw size={16} />
                </button>
              )}
              <button
                disabled={busy}
                title="删除"
                aria-label={
                  '删除 ' +
                  doc.title +
                  (doc.replacesId ? ' 新版' : originals.has(doc.id) ? ' 原版' : '')
                }
                onClick={() => {
                  setError('')
                  setDeleting({
                    id: doc.id,
                    title: doc.title,
                    replacesId: doc.replacesId,
                    candidateId: originals.get(doc.id) ?? null,
                  })
                }}
              >
                <Trash2 size={16} />
              </button>
            </div>
          )}
        </article>
      ))}
      {manage && target && (
        <DeleteDialog
          heading={target.replacesId ? '删除这个新版？' : '删除这份文档？'}
          message={
            '「' +
            target.title +
            '」将永久删除。' +
            (target.replacesId
              ? '本次仅删除新版，保留原版。'
              : (target.candidateId ? '同时取消尚未完成的替换。' : '') +
                '历史会话将保留，相关引用不再可用。')
          }
          busy={busy}
          error={!!error}
          close={() => {
            setDeleting(undefined)
            setError('')
          }}
          confirm={() =>
            void act(target.id, 'DELETE', {
              replacesId: target.replacesId,
              candidateId: target.candidateId,
            })
          }
        />
      )}
    </>
  )
}
