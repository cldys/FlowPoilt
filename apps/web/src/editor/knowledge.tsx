import { useState } from 'react'
import { useQuery, useMutation } from '@tanstack/react-query'
import type { KnowledgeDoc, Citation } from '@flowpilot/contracts'
import { api } from '../api'
export function Reference({ item }: { item: Citation }) {
  const [open, setOpen] = useState(false)
  const original = useQuery<{ body: string }>({
    queryKey: ['source', item.id],
    enabled: open,
    queryFn: () => api('/knowledge/' + item.id),
    gcTime: 0,
  })
  return (
    <div>
      <button className="aiHint" onClick={() => setOpen(!open)} aria-expanded={open}>
        出处 · {item.title} · 第 {item.ordinal} 段
        {item.rerankScore !== undefined && ' · 百炼重排'}
      </button>
      {open &&
        (original.isError ? (
          <p>文档已不可用</p>
        ) : original.isPending || original.isFetching ? (
          <p>读取中…</p>
        ) : (
          <blockquote>
            {original.data.body.split(item.quote).map((piece, i) => (
              <span key={i}>
                {i > 0 && <mark>{item.quote}</mark>}
                {piece}
              </span>
            ))}
          </blockquote>
        ))}
    </div>
  )
}
export function Knowledge({ ask }: { ask: () => void }) {
  const [title, setTitle] = useState(''),
    [body, setBody] = useState(''),
    [visibility, setVisibility] = useState('private')
  const [notice, setNotice] = useState('')
  const [preferCloud, setPreferCloud] = useState(true)
  const list = useQuery<{
    documents: KnowledgeDoc[]
    canUpload: boolean
    cloudEnabled: boolean
  }>({
    queryKey: ['knowledge'],
    queryFn: () => api('/knowledge'),
    gcTime: 0,
    refetchInterval: (q) =>
      q.state.data?.documents.some((d) => d.status === 'pending') ? 1500 : false,
  })
  const cloud = !!list.data?.cloudEnabled && preferCloud
  const upload = useMutation({
    mutationFn: () => api('/knowledge', { title, body, visibility, cloud }),
    onSuccess: () => {
      setTitle('')
      setBody('')
      setNotice('已提交，索引完成后即可提问。')
      void list.refetch()
    },
    onError: () => setNotice('上传失败，请检查内容和访问权限。'),
  })
  return (
    <div className="aiLog">
      <h3>知识库</h3>
      <p>仅检索有权读取的文档，回答引用原句。</p>
      <button className="aiHint" onClick={ask}>
        根据文档提问
      </button>
      {list.isError && <p role="alert">文档加载失败</p>}
      {list.data?.canUpload && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            upload.mutate()
          }}
        >
          <label>
            导入文本文件
            <input
              type="file"
              accept=".txt,.md"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                if (!file) return
                if (file.size > 200000) {
                  setNotice('文件过大，请分段上传。')
                  return
                }
                try {
                  setBody(await file.text())
                  setTitle(file.name.slice(0, 120))
                  setNotice('')
                } catch {
                  setNotice('文件读取失败')
                }
              }}
            />
          </label>
          <label>
            文档名称
            <input
              required
              maxLength={120}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label>
            原文
            <textarea
              required
              rows={4}
              maxLength={50000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
          {list.data.cloudEnabled && (
            <label>
              索引方式
              <select
                value={cloud ? 'cloud' : 'local'}
                onChange={(e) => setPreferCloud(e.target.value === 'cloud')}
              >
                <option value="local">仅在本机索引</option>
                <option value="cloud">百炼向量检索与重排</option>
              </select>
              {cloud && (
                <small>
                  文档片段将发给百炼。启用 DeepSeek
                  时，可见原句也会用于回答。仅上传允许外发的内容。
                </small>
              )}
            </label>
          )}
          <div>
            <select
              aria-label="可见范围"
              value={visibility}
              onChange={(e) => setVisibility(e.target.value)}
            >
              <option value="private">仅自己</option>
              <option value="public">工作区公开</option>
            </select>
            <button className="primary" disabled={upload.isPending || body.length > 50000}>
              {cloud ? '上传并用百炼索引' : '上传并索引'}
            </button>
          </div>
        </form>
      )}
      <p role="status">{notice}</p>
      {list.data?.documents.map((d) => (
        <article className="aiProposal" key={d.id}>
          {d.title}
          <br />
          <small>
            {d.visibility === 'public' ? '工作区公开' : '仅自己'} ·{' '}
            {
              {
                pending: '等待索引',
                ready: '可检索',
                failed: '索引失败，请检查内容后重新上传',
              }[d.status]
            }{' '}
            · {d.cloud ? '百炼' : '本地'}
          </small>
        </article>
      ))}
      {!list.data?.documents.length && <small>暂无可见文档</small>}
    </div>
  )
}
