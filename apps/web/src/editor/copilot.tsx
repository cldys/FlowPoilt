import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import {
  Sparkles,
  X,
  ArrowUp,
  Square,
  Check,
  LoaderCircle,
  RotateCw,
  ListChecks,
  BookOpen,
  Shuffle,
} from 'lucide-react'
import { useReactFlow } from '@xyflow/react'
import { Reference } from './knowledge'
import { fitOptions, type DraftProposal, type PreviewTarget } from './canvas'
import { ProposalSummary } from './proposal'
import {
  workflowDocument,
  type WorkflowDocument,
  type Citation,
  type AiCall,
} from '@flowpilot/contracts'
import { api, ApiError } from '../api'
import type { EditorStore } from './model'
import { FlowReport, inspectFlow, auditFlow, type CheckResult } from './flow-check'
import { explainInstruction, randomInstruction, ExplanationNodes } from './flow-shortcuts'
import './copilot.css'
import { CopilotAnswer } from './copilot-answer'
import { useCopilotScroll } from './copilot-scroll'
import { useCopilotWidth } from './copilot-width'
import { messages, type Session } from './ai-stream'
type Question = { instruction: string; shortcut?: 'explain' | 'random' }
export type Turn = Question & {
  check?: CheckResult
  explained?: WorkflowDocument
  answer: string
  error?: string
  steps: string[]
  call?: AiCall
  messageId?: string
  patch?: DraftProposal
  citations?: Citation[]
  state: 'active' | 'done' | 'error' | 'stopped'
}

function originLabel({ citations, call, state }: Turn) {
  if (citations !== undefined) return '知识库检索'
  if (!call && state === 'done') return '未调用模型'
}

function Progress({ turn }: { turn: Turn }) {
  const { steps, state, call } = turn
  if (state === 'active') {
    const current = steps.at(-1) ?? '正在发送请求'
    return (
      <div role="status" className="aiProgress">
        {!turn.answer &&
          steps.slice(0, -1).map((step, i) => (
            <span key={i}>
              <Check size={14} aria-hidden />
              {step}
            </span>
          ))}
        <strong aria-current="step">
          <LoaderCircle size={15} aria-hidden />
          {current}
        </strong>
      </div>
    )
  }
  const origin = originLabel(turn)
  const status =
    state === 'stopped'
      ? '已停止'
      : state === 'error'
        ? turn.answer
          ? '回复未完成'
          : '未完成'
        : turn.patch
          ? '已生成提案'
          : '已完成'
  const summary = (
    <>
      {origin && <span>{origin}</span>}
      {call && <span>{call.model}</span>}
      <span>{status}</span>
    </>
  )
  if (!steps.length) return <small className="aiTrace">{summary}</small>
  return (
    <details className="aiTrace">
      <summary>{summary}</summary>
      <ol aria-label="处理记录">
        {steps.map((step, i) => (
          <li key={i}>{step}</li>
        ))}
      </ol>
    </details>
  )
}

function CallDetails({ call }: { call: AiCall }) {
  const info = call.diagnostics
  return (
    <details>
      <summary>调用明细 · {call.elapsedMs} ms</summary>
      {call.model} · {call.promptVersion} · 第 {call.attempt} 次<br />
      请求 {call.id}
      <br />
      供应方 {call.providerId ?? '未知'}
      <br />
      输入 {call.inputTokens ?? '未知'} · 输出 {call.outputTokens ?? '未知'}
      {info && (
        <>
          <br />
          HTTP {info.httpStatus ?? '未知'}
          {info.errorCode && ' · 错误码 ' + info.errorCode}
          <br />
          正文 {info.contentChars} · 数据流 {info.streamChars} 字符
          <br />
          结束原因 {info.finishReason ?? '未知'} · {info.done ? '已收到' : '未收到'} [DONE]
        </>
      )}
    </details>
  )
}

type PreviewProps = {
  preview?: DraftProposal
  showPreview: Dispatch<SetStateAction<PreviewTarget | undefined>>
}

export function Copilot({
  store,
  open,
  checkTarget,
  editNode,
  simulate,
  preview,
  showPreview,
  close,
}: PreviewProps & {
  store: EditorStore
  open: boolean
  checkTarget?: { doc: WorkflowDocument }
  editNode: (id: string) => void
  simulate: (risks: import('@flowpilot/contracts').FlowFinding[]) => void
  close: () => void
}) {
  const [session, setSession] = useState<Session>()
  const panel = useCopilotWidth(open)
  const [error, setError] = useState('')
  const flow = useReactFlow()
  const [input, setInput] = useState('')
  const [turns, setTurns] = useState<Turn[]>([])
  const active = useRef<AbortController | null>(null)
  const sending = turns.some((t) => t.state === 'active')
  const currentCheck = turns.at(-1)?.check
  const busy =
    sending || currentCheck?.status === 'pending' || currentCheck?.audit?.status === 'pending'
  const { doc, saved } = store.getState()
  const nodes = doc.definition.nodes
  function locate(id: string) {
    const pos = doc.layout[id]
    if (!pos || preview) return
    store.getState().select(id)
    void flow.setCenter(pos.x + 105, pos.y + 35, { zoom: 1, duration: 200 })
  }
  const connecting = useRef<Promise<Session | undefined> | undefined>(undefined)
  function openSession() {
    if (!connecting.current) {
      setError('')
      connecting.current = api('/ai/sessions', { workflowId: store.getState().saved.id }).then(
        (value: Session) => {
          setSession(value)
          return value
        },
        () => {
          connecting.current = undefined
          setError('模型会话连接失败，请关闭助手后重试。')
          return undefined
        },
      )
    }
    return connecting.current
  }
  useEffect(() => {
    if (open) void openSession()
  }, [open])

  const checking = useRef<AbortController | null>(null)
  async function check(source: WorkflowDocument) {
    if (checking.current || store.getState().doc !== source) return
    const controller = new AbortController()
    checking.current = controller
    const { id, revision } = store.getState().saved
    const pending: CheckResult = {
      source,
      status: 'pending',
      issues: [],
      findings: [],
      invalid: false,
    }
    const turn: Turn = {
      instruction: '检查流程',
      state: 'done',
      steps: [],
      answer: '',
      check: pending,
    }
    setTurns((list) => [...(list.at(-1)?.check ? list.slice(0, -1) : list), turn])
    function show(result: CheckResult) {
      // Checks are serialized. A new check always replaces the last report.
      setTurns((list) => [...list.slice(0, -1), { ...turn, check: result }])
    }
    const unsubscribe = store.subscribe((state) => {
      if (state.doc === source && state.saved.revision === revision) return
      controller.abort()
      checking.current = null
      show({ ...pending, status: 'stale' })
      unsubscribe()
    })
    try {
      const result = await inspectFlow(id, source, controller.signal)
      if (controller.signal.aborted) return
      if (result.status !== 'complete' || result.issues.length) return show(result)
      show({ ...result, audit: { status: 'pending' } })
      const target = await openSession()
      if (controller.signal.aborted) return
      const audit = await auditFlow(target, source, revision, controller.signal)
      if (!controller.signal.aborted) show({ ...result, audit })
    } finally {
      unsubscribe()
      if (checking.current === controller) checking.current = null
    }
  }
  useEffect(() => {
    if (checkTarget) void check(checkTarget.doc)
  }, [checkTarget])
  const { logProps, jump } = useCopilotScroll(open, turns)
  useEffect(
    () => () => {
      active.current?.abort()
      checking.current?.abort()
    },
    [],
  )
  function update(fn: (turn: Turn) => Turn) {
    setTurns((list) => list.map((t) => (t.state === 'active' ? fn(t) : t)))
  }
  function stop() {
    active.current?.abort()
    active.current = null
    update((t) => ({ ...t, state: 'stopped', answer: '已停止，未修改画布。' }))
  }
  async function send(retry?: Question) {
    const question = { instruction: retry?.instruction ?? input.trim() }
    const shortcut = retry?.shortcut
    const { doc, saved } = store.getState()
    if (!session?.available || !question.instruction || active.current || checking.current)
      return
    if (shortcut === 'random' && doc.definition.nodes.length) return
    if (shortcut === 'explain' && !doc.definition.nodes.length) return
    showPreview(undefined)
    const controller = new AbortController()
    active.current = controller
    if (!retry) setInput('')
    setTurns((list) => [
      ...list,
      {
        ...question,
        shortcut,
        explained: shortcut === 'explain' ? doc : undefined,
        answer: '',
        steps: [],
        state: 'active',
      },
    ])
    // Parse at most once per paint during bursts. Flush before any change of state.
    let pending = ''
    let frame: number | undefined
    function flushText() {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      if (!pending || controller.signal.aborted) return
      const text = pending
      pending = ''
      update((t) => ({
        ...t,
        answer: t.answer + text,
        steps: t.answer ? t.steps : [...t.steps, '接收回复'],
      }))
    }
    try {
      await messages(
        session.id,
        { ...question, source: 'model', document: doc, revision: saved.revision },
        controller.signal,
        (event) => {
          if (active.current !== controller || controller.signal.aborted) return
          if (event.type === 'text') {
            pending += event.text
            frame ??= requestAnimationFrame(flushText)
            return
          }
          flushText()
          switch (event.type) {
            case 'tool':
              return update((t) => ({ ...t, steps: [...t.steps, event.text] }))
            case 'discardText':
              return update((t) => ({ ...t, answer: '' }))
            case 'error':
              return update((t) => ({
                ...t,
                state: 'error',
                error: event.text,
                call: event.call,
              }))
            case 'done': {
              if (shortcut === 'random' && !event.patch) {
                update((t) => ({
                  ...t,
                  state: 'error',
                  error: '未生成可用的流程示例，请重新生成。',
                  call: event.call,
                }))
                return
              }
              const patch =
                shortcut !== 'explain' && event.patch && event.messageId
                  ? { ...event.patch, sourceDoc: doc }
                  : undefined
              if (patch) showPreview({ patch })
              return update((t) => ({
                ...t,
                state: 'done',
                call: event.call,
                patch,
                citations: event.citations,
                messageId: event.messageId,
              }))
            }
          }
        },
      )
    } catch (e) {
      flushText()
      if (active.current === controller && !controller.signal.aborted)
        update((t) => ({
          ...t,
          state: 'error',
          error:
            e instanceof ApiError
              ? e.status === 409
                ? '草稿已变化，请重新打开并核对。'
                : e.status === 400
                  ? '请检查指令与画布配置。'
                  : e.message
              : '接收回复时连接中断，请重新生成。画布未修改。',
        }))
    } finally {
      if (active.current === controller) active.current = null
    }
  }
  const random = (previous?: string) =>
    void send({ shortcut: 'random', instruction: randomInstruction(previous) })
  return (
    <aside
      style={open ? { width: panel.width } : { display: 'none' }}
      data-open={open}
      data-expanded={panel.expanded}
      className="inspector copilot"
      aria-labelledby="copilot-title"
    >
      {panel.separator}
      <div className="panelTitle">
        <Sparkles size={17} />
        <h2 id="copilot-title">AI 编排助手</h2>
        {panel.toggle}
        <button aria-label="关闭助手" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <div className="aiLog" {...logProps} role="log">
        <h3>描述营销需求，帮你搭建流程、解释分支、发现风险。</h3>
        <p>
          {error ||
            (!session
              ? '正在建立会话…'
              : session.available
                ? '按需调用 ' +
                  session.modelLabel +
                  '，发送本次指令和当前流程，追问时可能包含近期问答。可检索你有权查看的文档。检查流程只发送当前流程。'
                : '')}{' '}
          助手无权审批、发布或发放权益。
          {session?.available &&
            session.cloudSearch &&
            ' 云端问答会将问题与获准原句交给已启用的模型。'}
        </p>
        {turns.map((t, i) =>
          t.check ? (
            <article key={i}>
              <p className="aiQuestion">检查流程</p>
              <FlowReport
                check={t.check}
                store={store}
                busy={busy}
                preview={preview}
                showPreview={showPreview}
                locate={locate}
                editNode={editNode}
                retry={() => void check(doc)}
                simulate={simulate}
              />
              {t.check.audit?.call && t.check.source === doc && (
                <CallDetails call={t.check.audit.call} />
              )}
            </article>
          ) : (
            <article key={i}>
              <p className="aiQuestion">
                {t.shortcut === 'explain' ? '解释流程' : t.instruction}
              </p>
              <Progress turn={t} />
              {t.state === 'error' && (
                <div className="aiFailure">
                  <p className="aiWarning" role="alert">
                    {t.error}
                  </p>
                  <button
                    type="button"
                    disabled={
                      busy ||
                      !!preview ||
                      (t.shortcut === 'random' && !!nodes.length) ||
                      (t.shortcut === 'explain' && !nodes.length)
                    }
                    onClick={() => void send(t)}
                  >
                    <RotateCw size={14} aria-hidden />
                    重新生成
                  </button>
                  <small>按当前画布 · {session?.modelLabel}</small>
                </div>
              )}
              {t.answer && (
                <CopilotAnswer
                  text={t.answer}
                  state={t.state}
                  literal={t.citations !== undefined || t.steps.includes('检索可见知识')}
                />
              )}
              {t.explained &&
                t.state === 'done' &&
                (t.explained !== doc ? (
                  <small>画布已变化，请重新解释。</small>
                ) : (
                  !preview && <ExplanationNodes document={doc} locate={locate} />
                ))}
              {t.citations?.map((item) => (
                <Reference item={item} key={item.id + '-' + item.ordinal} />
              ))}
              {t.patch && t.messageId && (
                <Preview
                  patch={t.patch}
                  another={t.shortcut === 'random' ? () => random(t.instruction) : undefined}
                  locked={busy}
                  id={t.messageId}
                  store={store}
                  preview={preview}
                  showPreview={showPreview}
                />
              )}
              {t.call && <CallDetails call={t.call} />}
            </article>
          ),
        )}
      </div>
      {jump}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        {session?.available === false && (
          <small className="aiWarning" role="status">
            {nodes.length ? '模型不可用，仍可检查流程。' : '模型不可用，请检查服务配置。'}
          </small>
        )}
        <textarea
          aria-label="给助手的指令"
          rows={3}
          placeholder="描述活动规则、调整条件或提问…"
          maxLength={2000}
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <div className="assistantActions">
          {nodes.length ? (
            <>
              <button
                type="button"
                disabled={busy || !!preview}
                onClick={() => void check(doc)}
              >
                <ListChecks size={15} />
                检查流程
              </button>
              <button
                type="button"
                disabled={!session?.available || busy || !!preview}
                onClick={() =>
                  void send({ instruction: explainInstruction, shortcut: 'explain' })
                }
              >
                <BookOpen size={15} />
                解释流程
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={!session?.available || busy || !!preview}
              onClick={() => random()}
            >
              <Shuffle size={15} />
              随机生成流程
            </button>
          )}
          {sending ? (
            <button key="stop" type="button" onClick={stop}>
              <Square size={13} />
              停止
            </button>
          ) : (
            <button
              key="send"
              className="primary"
              disabled={busy || !session?.available || !input.trim()}
            >
              <ArrowUp size={14} />
              发送
            </button>
          )}
        </div>
      </form>
    </aside>
  )
}
function Preview({
  patch,
  another,
  locked,
  id,
  store,
  preview,
  showPreview,
}: PreviewProps & {
  patch: DraftProposal
  another?: () => void
  locked: boolean
  id: string
  store: EditorStore
}) {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const [applied, setApplied] = useState<WorkflowDocument>()
  const flow = useReactFlow()
  const conflict = '草稿或提案已变化，请重新核对后生成新提案。'
  const { doc, saved } = store.getState()
  const stale = doc !== patch.sourceDoc || patch.revision !== saved.revision
  const status = result || (stale ? conflict : '')
  function locate(nodeId: string) {
    if (!status) showPreview({ patch, focus: nodeId })
    else if (doc === applied && !preview) {
      const pos = doc.layout[nodeId]
      if (!pos) return
      store.getState().select(nodeId)
      void flow.setCenter(pos.x + 105, pos.y + 35, { zoom: 1, duration: 200 })
    }
  }
  async function decide(decision: 'reject' | 'apply', replace = false) {
    setBusy(true)
    try {
      const reply = await api(
        '/ai/proposals/' + id + '/decision',
        decision === 'apply'
          ? { decision, document: doc, revision: saved.revision }
          : { decision },
      )
      if (decision === 'reject') {
        setResult(another ? '已放弃示例，未修改画布。' : '已拒绝，未修改画布。')
        if (replace && store.getState().doc === doc) another?.()
        return
      }
      const current = store.getState()
      if (current.doc !== doc || current.saved !== saved) {
        setResult(conflict)
        return
      }
      const next = workflowDocument.parse(reply.document)
      current.edit((d) => {
        d.definition = next.definition
        d.layout = next.layout
      })
      if (!doc.definition.nodes.length)
        requestAnimationFrame(() => void flow.fitView(fitOptions))
      setApplied(store.getState().doc)
      setResult('已应用到画布，可撤销。请独立复测并保存。')
    } catch (e) {
      setResult(
        e instanceof ApiError && e.status === 409 ? conflict : '操作失败。请重新生成提案。',
      )
    } finally {
      showPreview((target) => (target?.patch === patch ? undefined : target))
      setBusy(false)
    }
  }
  return (
    <section className="aiProposal">
      <header>
        <strong>
          {patch.before.definition.nodes.length
            ? '修改 ' + patch.changes.length + ' 项配置'
            : '新建流程'}
        </strong>
        {!status && <span className="aiPending">{busy ? '确认中' : '待确认'}</span>}
        <small>基于修订 {patch.revision}</small>
      </header>
      <ProposalSummary
        patch={patch}
        locate={!status || (doc === applied && !preview) ? locate : undefined}
      />
      {status ? (
        <p role="status">{status}</p>
      ) : (
        <footer>
          {preview !== patch && (
            <button
              className="previewLink"
              disabled={busy}
              onClick={() => showPreview({ patch })}
            >
              在画布预览
            </button>
          )}
          <button disabled={busy || locked} onClick={() => void decide('reject')}>
            {another ? '放弃' : '拒绝'}
          </button>
          {another && (
            <button
              disabled={busy || locked || !!(preview && preview !== patch)}
              onClick={() => void decide('reject', true)}
            >
              换一个
            </button>
          )}
          <button
            disabled={busy || locked || (!!preview && preview !== patch)}
            className="primary"
            onClick={() => void decide('apply')}
          >
            确认应用
          </button>
        </footer>
      )}
    </section>
  )
}
