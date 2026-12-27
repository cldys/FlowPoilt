import { DeleteDialog } from './knowledge-delete'
import { Answer, Passages } from './knowledge-evidence'
import { useLayoutEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  KnowledgeAsk,
  KnowledgeConversation,
  KnowledgeDoc,
  KnowledgeSession,
  KnowledgeStage,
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

const progressLabels: Record<KnowledgeStage, string> = {
  search: '正在检索文档…',
  rank: '正在对相关片段重排…',
  generate: '正在根据原文生成回答…',
  verify: '正在核验结论和出处…',
  retry: '正在补充检索…',
}

function Progress({ requestId }: { requestId?: string }) {
  const progress = useQuery<{ stage: KnowledgeStage | null }>({
    queryKey: ['knowledge-progress', requestId],
    queryFn: ({ signal }) => api('/knowledge/progress/' + requestId, undefined, 'GET', signal),
    enabled: !!requestId,
    refetchInterval: 600,
    gcTime: 0,
  })
  return (
    <p className="qaNote" role="status">
      {progressLabels[progress.data?.stage ?? 'search']}
    </p>
  )
}

const errorLabels: Record<number, string> = {
  409: '会话已更新，请先核对记录。',
  422: '可用文档发生变化，请核对更新后的检索范围。',
  502: '回答生成或核验失败，问题已保留。',
  503: '检索服务暂时不可用，问题已保留。',
}

type Props = {
  owner: string
  active: boolean
  documents: KnowledgeDoc[]
  cloudEnabled: boolean
  generationEnabled: boolean
  admin: boolean
  refresh: () => void
}

export function KnowledgeQA({
  owner,
  active,
  documents,
  cloudEnabled,
  generationEnabled,
  admin,
  refresh,
}: Props) {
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
      if (sessionId && [404, 409, 422].includes(error.status)) void conversation.refetch()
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
  const failure = ask.error instanceof ApiError ? ask.error : undefined
  const status = failure?.status
  const unavailable = !!scope && (!ready.has(scope) || status === 422)
  const passages =
    failure?.passages?.filter(({ id }) => ready.has(id) && (!scope || scope === id)) ?? []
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
          {!sessionId && !ask.isPending && !passages.length ? (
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
          ) : sessionId &&
            (conversation.isPending || (status === 422 && conversation.isFetching)) ? (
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
              <Answer key={turn.id} turn={turn} documents={ready} admin={admin} />
            ))
          )}
          {ask.isPending && (
            <article>
              <p className="qaQuestion">{question}</p>
              <Progress
                requestId={cloud && generationEnabled ? ask.variables.requestId : undefined}
              />
            </article>
          )}
          {!!passages.length && (
            <article>
              <p className="qaQuestion">{question}</p>
              <p className="qaNote">本次未生成回答，可先核对相关原文。</p>
              <Passages documents={ready} citations={passages} />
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
                {errorLabels[status ?? 0] ?? '提问失败，问题已保留。'}
                <button type="submit" className="clearFilters" disabled={disabled}>
                  重试
                </button>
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
            {!cloud
              ? '仅在本机检索。回答引用文档原句。'
              : generationEnabled
                ? '当前问题和获准的云端材料可能发给百炼和 DeepSeek。百炼不接收历史对话。DeepSeek 还会接收同会话同范围最近最多三轮仍有效的云端问答。本机文档不外发。'
                : '当前问题和获准的云端文档片段可能发送给百炼。本机文档和历史会话不会外发。'}
          </small>
        </form>
      </section>
      {deleting && (
        <DeleteDialog
          heading="删除这条会话？"
          message={'「' + deleting.title + '」的问答记录将永久删除，知识库文档会保留。'}
          close={() => setDeleting(undefined)}
          busy={remove.isPending}
          error={remove.isError}
          confirm={() => remove.mutate(deleting.id)}
        />
      )}
    </div>
  )
}
