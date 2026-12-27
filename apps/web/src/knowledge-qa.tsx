import { useLayoutEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  Citation,
  KnowledgeAsk,
  KnowledgeConversation,
  KnowledgeDoc,
  KnowledgeSession,
  KnowledgeTurn,
} from '@flowpilot/contracts'
import {
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  Files,
  MessageSquare,
  Plus,
  Trash2,
} from 'lucide-react'
import { api, ApiError } from './api'

function Evidence({ citation }: { citation: Citation }) {
  const { title, ordinal, passage, quote } = citation
  const at = passage.indexOf(quote)
  return (
    <div className="qaEvidence">
      <p>{quote}</p>
      <details>
        <summary>
          {title} · 第 {ordinal} 段
        </summary>
        <blockquote>
          {at < 0 ? (
            passage
          ) : (
            <>
              {passage.slice(0, at)}
              <mark>{quote}</mark>
              {passage.slice(at + quote.length)}
            </>
          )}
        </blockquote>
      </details>
    </div>
  )
}

function Answer({
  turn,
  documents,
}: {
  turn: KnowledgeTurn
  documents: Map<string, KnowledgeDoc>
}) {
  const scope = turn.documentId ? documents.get(turn.documentId)?.title : '全部可见文档'
  const citations = turn.citations.filter((item) => documents.has(item.id))
  return (
    <article>
      <p className="qaQuestion">{turn.question}</p>
      <div className="qaSource">
        <BookOpen size={15} />
        {scope ?? '原文档不可用'}
      </div>
      {citations.map((item, i) => (
        <Evidence citation={item} key={i} />
      ))}
      {turn.unavailable || !scope || citations.length !== turn.citations.length ? (
        <p className="qaNote">部分引用已不可用，请重新提问。</p>
      ) : (
        !citations.length && <p>在当前范围内未找到依据，请补充活动名称或调整检索范围。</p>
      )}
    </article>
  )
}

function DeleteDialog({
  session,
  busy,
  error,
  close,
  confirm,
}: {
  session: KnowledgeSession
  busy: boolean
  error: boolean
  close: () => void
  confirm: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  return (
    <dialog
      className="draftDialog campaignDialog"
      ref={dialog}
      aria-labelledby="delete-session"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <h2 id="delete-session">删除这条会话？</h2>
      <p>「{session.title}」的问答记录将永久删除，知识库文档会保留。</p>
      {error && <p role="alert">删除失败，请重试。</p>}
      <div className="actions">
        <button className="secondary" disabled={busy} onClick={close}>
          取消
        </button>
        <button className="primary qaRemove" disabled={busy} onClick={confirm}>
          {busy ? '正在删除…' : '确认删除'}
        </button>
      </div>
    </dialog>
  )
}

type Props = {
  owner: string
  active: boolean
  documents: KnowledgeDoc[]
  cloudEnabled: boolean
  refresh: () => void
}

export function KnowledgeQA({ owner, active, documents, cloudEnabled, refresh }: Props) {
  const [sessionId, setSessionId] = useState('')
  const [selection, setSelection] = useState<string>()
  const [question, setQuestion] = useState('')
  const [deleting, setDeleting] = useState<KnowledgeSession>()
  const input = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  // React Query may notify observers after both clicks of a double-click.
  const submitting = useRef(false)
  const client = useQueryClient()
  const history = useQuery<KnowledgeSession[]>({
    queryKey: ['knowledge-sessions', owner],
    queryFn: ({ signal }) => api('/knowledge/sessions', undefined, 'GET', signal),
    enabled: active,
    gcTime: 0,
  })
  const key = (id: string) => ['knowledge-conversation', owner, id]
  const conversation = useQuery<KnowledgeConversation>({
    queryKey: key(sessionId),
    queryFn: ({ signal }) => api('/knowledge/sessions/' + sessionId, undefined, 'GET', signal),
    enabled: active && !!sessionId,
    gcTime: 0,
  })
  const ask = useMutation({
    mutationFn: (body: KnowledgeAsk): Promise<KnowledgeConversation> =>
      api('/knowledge/ask', body),
    onSuccess: async (data) => {
      await client.cancelQueries({ queryKey: key(data.id) })
      client.setQueryData(key(data.id), data)
      setSessionId(data.id)
      setQuestion('')
      setSelection(undefined)
      void history.refetch()
    },
    onError: (error) => {
      if (!(error instanceof ApiError)) return
      if (error.status === 404 || error.status === 409) void conversation.refetch()
      if (error.status === 403 || error.status === 422) refresh()
    },
    onSettled: () => {
      submitting.current = false
    },
  })
  function switchTo(id: string) {
    setSessionId(id)
    setSelection(undefined)
    setQuestion('')
    ask.reset()
  }
  const remove = useMutation({
    mutationFn: (id: string) => api('/knowledge/sessions/' + id, undefined, 'DELETE'),
    onSuccess: (_, id) => {
      if (sessionId === id) switchTo('')
      setDeleting(undefined)
      void history.refetch()
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 403) refresh()
    },
  })
  const busy = ask.isPending || remove.isPending
  const last = conversation.data?.turns.at(-1)
  const scope = selection ?? last?.documentId ?? ''
  const ready = new Map(documents.filter((d) => d.status === 'ready').map((d) => [d.id, d]))
  const status = ask.error instanceof ApiError ? ask.error.status : undefined
  const unavailable = !!scope && (!ready.has(scope) || status === 422)
  const cloud = cloudEnabled && (!scope || ready.get(scope)?.cloud)
  const disabled =
    busy || unavailable || !ready.size || (!!sessionId && !conversation.isSuccess)

  useLayoutEffect(() => {
    if (active && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [active, last?.id, ask.isPending])

  if (!active) return null
  if (
    [history.error, conversation.error, ask.error, remove.error].some(
      (e) => e instanceof ApiError && e.status === 403,
    )
  )
    return (
      <div className="empty" role="alert">
        当前账号没有操作权限
      </div>
    )

  function submit() {
    if (submitting.current || disabled || !question.trim()) return
    submitting.current = true
    ask.mutate({
      question: question.trim(),
      documentId: scope || undefined,
      sessionId: sessionId || undefined,
      previousId: last?.id,
      requestId:
        ask.isError && ask.variables.previousId === last?.id
          ? ask.variables.requestId
          : crypto.randomUUID(),
    })
  }

  return (
    <div className="list qaPanel">
      <aside aria-label="历史会话">
        <button className="primary" onClick={() => switchTo('')} disabled={busy}>
          <Plus size={17} />
          新建会话
        </button>
        <h2>历史会话</h2>
        <div className="qaHistory">
          {history.isPending ? (
            <p role="status">正在读取会话…</p>
          ) : history.isError ? (
            <p role="alert">
              会话加载失败，
              <button className="clearFilters" onClick={() => void history.refetch()}>
                重试
              </button>
            </p>
          ) : !history.data.length ? (
            <p>提问后会话会保存在这里</p>
          ) : (
            history.data.map((session) => (
              <div
                key={session.id}
                className="qaSession"
                data-current={session.id === sessionId}
              >
                <button
                  title={session.title}
                  aria-pressed={session.id === sessionId}
                  disabled={busy}
                  onClick={() => switchTo(session.id)}
                >
                  <MessageSquare size={15} />
                  <span>{session.title}</span>
                </button>
                <button
                  disabled={busy}
                  aria-label={'删除会话 ' + session.title}
                  title="删除会话"
                  onClick={() => {
                    remove.reset()
                    setDeleting(session)
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))
          )}
        </div>
      </aside>
      <section aria-label="知识问答">
        <div className="qaLog" role="log" aria-label="问答记录" ref={log}>
          {!sessionId && !ask.isPending ? (
            <div className="qaWelcome">
              <BookOpen size={29} />
              <h2>{ready.size ? '想了解什么规则？' : '暂无可检索文档'}</h2>
              {ready.size ? (
                <>
                  <p>从 {ready.size} 份可见文档中查找答案，展开出处核对原文。</p>
                  <div>
                    {['会员赠券金额是多少？', '优惠券有效期是多久？'].map((example) => (
                      <button
                        key={example}
                        onClick={() => {
                          setQuestion(example)
                          ask.reset()
                          input.current?.focus()
                        }}
                      >
                        {example}
                        <ArrowUpRight size={15} />
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <p>请前往「文档管理」查看索引进度，或联系管理员上传文档。</p>
              )}
            </div>
          ) : sessionId && conversation.isPending ? (
            <p className="empty" role="status">
              正在读取问答…
            </p>
          ) : conversation.isError ? (
            <div className="empty">
              <p role="alert">
                {conversation.error instanceof ApiError && conversation.error.status === 404
                  ? '会话已不存在，请新建会话。'
                  : '读取问答失败'}
              </p>
              <button className="clearFilters" onClick={() => void conversation.refetch()}>
                重试
              </button>
            </div>
          ) : (
            conversation.data?.turns.map((turn) => (
              <Answer key={turn.id} turn={turn} documents={ready} />
            ))
          )}
          {ask.isPending && (
            <article>
              <p className="qaQuestion">{question}</p>
              <p className="qaNote" role="status">
                正在检索文档…
              </p>
            </article>
          )}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          {unavailable ? (
            <p role="alert">所选文档已不可用，请重新选择检索范围。</p>
          ) : (
            ask.isError && (
              <p role="alert">
                {status === 409
                  ? '会话已更新，请核对记录后重试。'
                  : '提问失败，问题已保留，请重试。'}
              </p>
            )
          )}
          <div className="qaComposer">
            <textarea
              aria-label="输入问题"
              placeholder={
                sessionId
                  ? '继续追问，或提出新的问题…'
                  : '输入问题，按 Enter 发送，Shift + Enter 换行'
              }
              maxLength={500}
              value={question}
              rows={2}
              disabled={busy || (!ready.size && !scope)}
              onChange={(e) => {
                setQuestion(e.target.value)
                ask.reset()
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  submit()
                }
              }}
            />
            <div>
              <label className="qaScope">
                <Files size={15} />
                <select
                  aria-label="检索范围"
                  value={scope}
                  disabled={busy || (!!sessionId && !conversation.isSuccess)}
                  onChange={(e) => {
                    setSelection(e.target.value)
                    ask.reset()
                  }}
                >
                  <option value="">全部可见文档</option>
                  {unavailable && (
                    <option value={scope} disabled>
                      原文档不可用
                    </option>
                  )}
                  {[...ready.values()].map((doc) => (
                    <option key={doc.id} value={doc.id}>
                      {doc.title}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} />
              </label>
              <button
                aria-label="发送问题"
                className="primary"
                type="submit"
                disabled={disabled || !question.trim()}
              >
                <ArrowUp size={20} />
              </button>
            </div>
          </div>
          <small>
            {cloud
              ? '当前问题和获准的云端文档片段可能发送给百炼。本机文档和历史会话不会外发。'
              : '仅在本机检索。回答引用文档原句。'}
          </small>
        </form>
      </section>
      {deleting && (
        <DeleteDialog
          session={deleting}
          close={() => setDeleting(undefined)}
          busy={remove.isPending}
          error={remove.isError}
          confirm={() => remove.mutate(deleting.id)}
        />
      )}
    </div>
  )
}
