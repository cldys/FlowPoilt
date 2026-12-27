import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { KnowledgeDoc, Profile } from '@flowpilot/contracts'
import { BookOpen, Library, MessagesSquare, RefreshCw } from 'lucide-react'
import { api, ApiError } from './api'
import { KnowledgeQA } from './knowledge-qa'
import { DocumentList } from './knowledge-documents'
import { KnowledgeImport } from './knowledge-import'
import './knowledge.css'

export default function Knowledge({ who }: { who: Profile }) {
  const admin = who.permissions.includes('admin:manage')
  const [batch, setBatch] = useState<string>()
  const listTop = useRef<HTMLElement>(null)
  const [tab, setTab] = useState('qa')
  const list = useQuery<{
    documents: KnowledgeDoc[]
    canUpload: boolean
    cloudEnabled: boolean
    generationEnabled: boolean
  }>({
    queryKey: ['knowledge', who.id, admin],
    queryFn: ({ signal }) => api('/knowledge', undefined, 'GET', signal),
    gcTime: 0,
    refetchInterval: (q) =>
      q.state.status === 'success' &&
      q.state.data?.documents.some((d) => d.status !== 'ready' && d.status !== 'failed')
        ? 1500
        : false,
  })
  const refresh = () => void list.refetch()
  const denied = list.error instanceof ApiError && list.error.status === 403
  const manage = admin && !denied && !!list.data?.canUpload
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
            generationEnabled={list.data.generationEnabled}
            admin={manage}
            refresh={refresh}
          />
        )}
      </div>
      <div id="docs" role="tabpanel" aria-labelledby="docs-tab" hidden={tab !== 'docs'}>
        <div className="knowledgePage">
          {tab === 'docs' && (
            <section aria-label="文档列表" ref={listTop}>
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
                    {manage && list.data.cloudEnabled
                      ? '上传第一份活动规则，索引完成后即可提问。'
                      : manage
                        ? '启用百炼后即可导入文档。'
                        : '管理员公开的文档会显示在这里。'}
                  </div>
                ) : (
                  <DocumentList
                    key={batch}
                    initialBatch={batch}
                    documents={list.data.documents}
                    manage={manage}
                    cloudEnabled={list.data.cloudEnabled}
                    refresh={refresh}
                  />
                )}
              </div>
            </section>
          )}
          {manage && list.data && (
            <KnowledgeImport
              key={who.id}
              cloudEnabled={list.data.cloudEnabled}
              refresh={refresh}
              submitted={(id) => {
                setBatch(id)
                refresh()
                if (listTop.current && listTop.current.getBoundingClientRect().top < 0)
                  listTop.current.scrollIntoView()
              }}
            />
          )}
        </div>
      </div>
    </>
  )
}
