import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import type { KnowledgeDoc, Profile } from '@flowpilot/contracts'
import {
  BookOpen,
  FileText,
  FileUp,
  Library,
  MessagesSquare,
  RefreshCw,
  Upload,
} from 'lucide-react'
import { api, ApiError } from './api'
import { KnowledgeQA } from './knowledge-qa'
import './knowledge.css'

const statusLabels = {
  pending: '等待索引',
  ready: '可检索',
  failed: '索引失败，请检查内容后重新上传',
}

export default function Knowledge({ who }: { who: Profile }) {
  const admin = who.permissions.includes('admin:manage')
  const [tab, setTab] = useState('qa')
  const list = useQuery<{
    documents: KnowledgeDoc[]
    canUpload: boolean
    cloudEnabled: boolean
  }>({
    queryKey: ['knowledge', who.id, admin],
    queryFn: ({ signal }) => api('/knowledge', undefined, 'GET', signal),
    gcTime: 0,
    refetchInterval: (q) =>
      q.state.status === 'success' &&
      q.state.data?.documents.some((d) => d.status === 'pending')
        ? 1500
        : false,
  })
  const refresh = () => void list.refetch()
  const denied = list.error instanceof ApiError && list.error.status === 403
  return (
    <>
      <div className="pageTitle knowledgeHeader">
        <h1>知识库</h1>
        <div role="tablist" aria-label="知识库">
          {[
            { id: 'qa', label: '知识问答', Icon: MessagesSquare },
            { id: 'docs', label: '文档管理', Icon: Library },
          ].map(({ id, label, Icon }) => (
            <button
              key={id}
              id={id + '-tab'}
              role="tab"
              aria-selected={tab === id}
              aria-controls={id}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
              onKeyDown={(e) => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
                e.preventDefault()
                const next =
                  e.key === 'Home'
                    ? 'qa'
                    : e.key === 'End'
                      ? 'docs'
                      : tab === 'qa'
                        ? 'docs'
                        : 'qa'
                setTab(next)
                document.getElementById(next + '-tab')?.focus()
              }}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </div>
      </div>
      <div id="qa" role="tabpanel" aria-labelledby="qa-tab" hidden={tab !== 'qa'}>
        {tab === 'qa' && list.isPending && (
          <div className="list empty" role="status">
            正在加载文档…
          </div>
        )}
        {tab === 'qa' && list.isError && (
          <div className="list empty">
            <b role="alert">{denied ? list.error.message : '文档加载失败'}</b>
            <button className="clearFilters" disabled={list.isFetching} onClick={refresh}>
              重试
            </button>
          </div>
        )}
        {!denied && list.data && (
          <KnowledgeQA
            key={who.id + admin}
            owner={who.id}
            active={tab === 'qa' && list.isSuccess}
            documents={list.data.documents}
            cloudEnabled={list.data.cloudEnabled}
            refresh={refresh}
          />
        )}
      </div>
      <div id="docs" role="tabpanel" aria-labelledby="docs-tab" hidden={tab !== 'docs'}>
        <div className="knowledgePage">
          {tab === 'docs' && (
            <section aria-label="文档列表">
              <div className="toolbar">
                <h2 className="sectionTitle">
                  <Library size={18} />
                  文档列表
                  {list.isSuccess && <span>{list.data.documents.length}</span>}
                </h2>
                <button
                  className="refreshCampaigns"
                  aria-label="刷新文档"
                  title="刷新文档"
                  disabled={list.isFetching}
                  onClick={refresh}
                >
                  <RefreshCw size={16} />
                </button>
              </div>
              <div className="list">
                {list.isPending ? (
                  <div className="empty" role="status">
                    正在加载文档…
                  </div>
                ) : list.isError ? (
                  <div className="empty">
                    <b role="alert">{denied ? list.error.message : '文档加载失败'}</b>
                    <button
                      className="clearFilters"
                      onClick={refresh}
                      disabled={list.isFetching}
                    >
                      重试
                    </button>
                  </div>
                ) : !list.data.documents.length ? (
                  <div className="empty" role="status">
                    <BookOpen size={28} />
                    <b>暂无可见文档</b>
                    {admin && list.data.canUpload
                      ? '上传第一份活动规则，索引完成后即可提问。'
                      : '管理员公开的文档会显示在这里。'}
                  </div>
                ) : (
                  list.data.documents.map((doc) => (
                    <article className="row" key={doc.id}>
                      <span className="itemIcon">
                        <FileText size={19} />
                      </span>
                      <div>
                        <b>{doc.title}</b>
                        <p data-status={doc.status}>
                          {doc.visibility === 'public' ? '工作区公开' : '仅自己'} ·{' '}
                          {statusLabels[doc.status]} · {doc.cloud ? '百炼' : '本地'}
                        </p>
                      </div>
                    </article>
                  ))
                )}
              </div>
            </section>
          )}
          {admin && !denied && list.data?.canUpload && (
            <UploadDocument cloudEnabled={list.data.cloudEnabled} refresh={refresh} />
          )}
        </div>
      </div>
    </>
  )
}

function UploadDocument({
  cloudEnabled,
  refresh,
}: {
  cloudEnabled: boolean
  refresh: () => void
}) {
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [visibility, setVisibility] = useState('private')
  const [preferCloud, setPreferCloud] = useState(true)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  const cloud = cloudEnabled && preferCloud
  const upload = useMutation({
    mutationFn: () => api('/knowledge', { title, body, visibility, cloud }),
    onSuccess: () => {
      setTitle('')
      setBody('')
      refresh()
    },
    onError: (e) => {
      setError('上传失败，请检查内容和访问权限后重试。')
      if (e instanceof ApiError && e.status === 403) refresh()
    },
  })
  const busy = reading || upload.isPending
  return (
    <form
      className="knowledgeUpload"
      aria-label="上传文档"
      onSubmit={(e) => {
        e.preventDefault()
        if (busy) return
        setError('')
        upload.mutate()
      }}
    >
      <div className="toolbar">
        <h2 className="sectionTitle">
          <Upload size={18} />
          上传文档
        </h2>
        <label className="knowledgeFile">
          <FileUp size={16} />
          导入文本文件
          <input
            type="file"
            accept=".txt,.md"
            disabled={busy}
            onChange={async (e) => {
              const file = e.target.files?.[0]
              if (!file) return
              e.target.value = ''
              upload.reset()
              setError('')
              if (file.size > 200000) {
                setError('文件过大，请分段上传。')
                return
              }
              setReading(true)
              try {
                setBody(await file.text())
                setTitle(file.name.slice(0, 120))
              } catch {
                setError('文件读取失败，请重新导入。')
              } finally {
                setReading(false)
              }
            }}
          />
        </label>
      </div>
      <fieldset className="list" disabled={busy}>
        <label>
          文档名称
          <input
            required
            maxLength={120}
            value={title}
            placeholder="例如，会员满额礼活动规则"
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <div>
          <label htmlFor="knowledge-body">原文</label>
          <textarea
            id="knowledge-body"
            required
            rows={5}
            maxLength={50000}
            placeholder="粘贴文档内容或导入 .txt、.md 文件"
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
        </div>
        <div className="knowledgeOptions">
          <label>
            可见范围
            <select value={visibility} onChange={(e) => setVisibility(e.target.value)}>
              <option value="private">仅自己</option>
              <option value="public">工作区公开</option>
            </select>
          </label>
          {cloudEnabled && (
            <label>
              索引方式
              <select
                value={cloud ? 'cloud' : 'local'}
                onChange={(e) => setPreferCloud(e.target.value === 'cloud')}
              >
                <option value="local">仅在本机索引</option>
                <option value="cloud">百炼向量检索与重排</option>
              </select>
            </label>
          )}
        </div>
        {cloud && (
          <small>
            文档片段将发给百炼。启用 DeepSeek 时，可见原句也会用于回答。仅上传允许外发的内容。
          </small>
        )}
        <button
          className="primary"
          disabled={body.length > 50000 || !body.trim() || !title.trim()}
        >
          {busy
            ? reading
              ? '正在读取…'
              : '正在上传…'
            : cloud
              ? '上传并用百炼索引'
              : '上传并索引'}
        </button>
        {body.length > 50000 || error ? (
          <p role="alert">{body.length > 50000 ? '原文超过 50000 字，请分段上传。' : error}</p>
        ) : (
          upload.isSuccess &&
          !title &&
          !body && <p role="status">已提交，索引完成后即可提问。</p>
        )}
      </fieldset>
    </form>
  )
}
