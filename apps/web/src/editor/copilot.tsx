import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { Sparkles, X, ArrowUp, Square, Check, LoaderCircle, RotateCw } from 'lucide-react'
import { useReactFlow } from '@xyflow/react'
import { Knowledge, Reference } from './knowledge'
import { fitOptions, type DraftProposal, type PreviewTarget } from './canvas'
import { ProposalSummary } from './proposal'
import {
  rewardBrief,
  type SimulationExample,
  simulationExample,
  workflowDocument,
  type WorkflowDocument,
  type Citation,
  type AiCall,
  type AiInput,
} from '@flowpilot/contracts'
import { api, ApiError } from '../api'
import type { EditorStore } from './model'
import './copilot.css'
import { useCopilotWidth } from './copilot-width'
import { messages, type Session } from './ai-stream'
type Turn = Pick<AiInput, 'instruction' | 'source' | 'review'> & {
  answer: string
  error?: string
  steps: string[]
  call?: AiCall
  messageId?: string
  patch?: DraftProposal
  sample?: SimulationExample
  citations?: Citation[]
  state: 'active' | 'done' | 'error' | 'stopped'
}

// Selecting a model does not guarantee a call. A local check may have ended the turn.
function originLabel({ citations, source, call, state }: Turn) {
  if (citations || source === 'knowledge') return '知识库检索'
  if (source === 'cases') return '规则生成'
  if (source === 'demo') return '预置演示'
  if (!call && state === 'done') return '未调用模型'
}

function Progress({ turn }: { turn: Turn }) {
  const { steps, state, call } = turn
  if (state === 'active') {
    const current = steps.at(-1) ?? '正在发送请求'
    return (
      <div role="status" className="aiProgress">
        {steps.slice(0, -1).map((step, i) => (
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
  reviewTarget,
  previewCase,
  preview,
  showPreview,
  close,
}: PreviewProps & {
  store: EditorStore
  open: boolean
  reviewTarget?: { runId: string; brief?: string }
  previewCase: (sample: SimulationExample, brief: string) => void
  close: () => void
}) {
  const [session, setSession] = useState<Session>()
  const panel = useCopilotWidth(open)
  const [library, setLibrary] = useState(false)
  const [error, setError] = useState('')
  const [source, setSource] = useState<AiInput['source']>('demo')
  const [input, setInput] = useState('')
  const [review, setReview] = useState<AiInput['review']>()
  function startReview(target: AiInput['review'], brief?: string) {
    setLibrary(false)
    setReview(target)
    setSource((s) => (s === 'knowledge' || s === 'cases' ? 'demo' : s))
    setInput(brief ?? store.getState().saved.brief)
  }
  useEffect(() => {
    if (reviewTarget) startReview({ runId: reviewTarget.runId }, reviewTarget.brief)
  }, [reviewTarget])
  const [turns, setTurns] = useState<Turn[]>([])
  const active = useRef<AbortController | null>(null)
  const log = useRef<HTMLDivElement>(null)
  const busy = turns.at(-1)?.state === 'active'
  useEffect(() => {
    if (!open || session) return
    let live = true
    api('/ai/sessions', { workflowId: store.getState().saved.id }).then(
      (value) => {
        if (live) {
          setSession(value)
          setError('')
        }
      },
      () => {
        if (live) setError('暂时无法打开助手，请关闭后重试')
      },
    )
    return () => {
      live = false
    }
  }, [open, session, store])
  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    const panel = log.current
    if (!open || library || !panel) return
    // Follow the active step, then start at the result so long reviews don't hide their findings.
    const result = panel.querySelector('article:last-child .aiTrace')
    if (result) {
      panel.scrollTop +=
        result.getBoundingClientRect().top - panel.getBoundingClientRect().top - 8
    } else {
      panel.scrollTop = panel.scrollHeight
    }
  }, [turns, open, library])
  function update(fn: (turn: Turn) => Turn) {
    setTurns((list) => [...list.slice(0, -1), fn(list.at(-1)!)])
  }
  function stop() {
    active.current?.abort()
    active.current = null
    update((t) => ({ ...t, state: 'stopped', answer: '已停止，未修改画布。' }))
  }
  async function send(retry?: Turn) {
    const question = retry
      ? { instruction: retry.instruction, source: retry.source, review: retry.review }
      : { instruction: input.trim(), source, review }
    if (!session || !question.instruction || active.current) return
    showPreview(undefined)
    const controller = new AbortController()
    active.current = controller
    const { doc, saved } = store.getState()
    if (!retry) {
      setReview(undefined)
      setInput('')
    }
    setTurns((list) => [...list, { ...question, answer: '', steps: [], state: 'active' }])
    try {
      await messages(
        session.id,
        { ...question, document: doc, revision: saved.revision },
        controller.signal,
        (event) => {
          if (active.current !== controller || controller.signal.aborted) return
          const patch =
            event.type === 'done' && event.patch && event.messageId
              ? { ...event.patch, sourceDoc: doc }
              : undefined
          if (patch) showPreview({ patch })
          update((t) => {
            switch (event.type) {
              case 'tool':
                return { ...t, steps: [...t.steps, event.text] }
              case 'text':
                return {
                  ...t,
                  answer: t.answer + event.text,
                  steps: t.answer ? t.steps : [...t.steps, '接收回复'],
                }
              case 'error':
                return { ...t, state: 'error', error: event.text, call: event.call }
              case 'done':
                return {
                  ...t,
                  state: 'done',
                  call: event.call,
                  patch,
                  citations: event.citations,
                  sample: event.sample,
                  messageId: event.messageId,
                }
            }
          })
        },
      )
    } catch (e) {
      if (active.current === controller && !controller.signal.aborted)
        update((t) => ({
          ...t,
          state: 'error',
          error:
            e instanceof ApiError
              ? e.status === 409
                ? '草稿或报告已变化，请重新打开并核对。'
                : e.status === 400
                  ? '请检查指令与画布配置。'
                  : e.message
              : '接收回复时连接中断，请重新生成。画布未修改。',
        }))
    } finally {
      if (active.current === controller) active.current = null
    }
  }
  const nodes = store.getState().doc.definition.nodes
  const model = source === 'model'
  const canChangeCoupon = nodes.filter((n) => n.type === 'coupon').length === 1
  return (
    <aside
      style={open ? { width: panel.width } : { display: 'none' }}
      data-open={open}
      data-expanded={panel.expanded}
      className="inspector copilot"
      aria-label="编排助手"
    >
      {panel.separator}
      <div className="panelTitle">
        <Sparkles size={17} />
        <h2>Copilot</h2>
        <button disabled={busy} onClick={() => startReview({})}>
          规则预审
        </button>
        <button disabled={busy} onClick={() => setLibrary(!library)}>
          {library ? '返回对话' : '知识库'}
        </button>
        {panel.toggle}
        <button aria-label="关闭助手" onClick={close}>
          <X size={16} />
        </button>
      </div>
      {open && library && (
        <Knowledge
          ask={() => {
            setLibrary(false)
            setReview(undefined)
            setSource('knowledge')
          }}
        />
      )}
      <div
        className="aiLog"
        style={library ? { display: 'none' } : undefined}
        ref={log}
        role="log"
      >
        <h3>一起检查营销流程</h3>
        <p>
          {error ||
            (!session
              ? '正在建立会话…'
              : model
                ? '发送后，模型将读取你的指令和当前流程。'
                : session.available
                  ? '可切换至' + session.modelLabel + '，按当前画布编排或预审。'
                  : '模型不可用，可使用预置演示。')}{' '}
          助手无权审批、发布或发放权益。
          {session?.cloudSearch && ' 云端问答会将问题与获准原句交给已启用的模型。'}
        </p>
        {!turns.length && !review && (source === 'demo' || source === 'model') && (
          <button className="aiHint" onClick={() => setInput('检查当前画布的流程结构')}>
            检查当前画布的流程结构
          </button>
        )}
        {!turns.length &&
          !review &&
          (source === 'demo' || model) &&
          (!nodes.length ? (
            <button
              className="aiHint"
              onClick={() =>
                setInput(
                  model
                    ? '用户注册后赠送 100 积分，等待 24 小时后发送一条欢迎短信，然后结束。'
                    : rewardBrief,
                )
              }
            >
              {model ? '生成注册奖励流程' : '生成会员满额礼'}
            </button>
          ) : model ? (
            <button
              className="aiHint"
              onClick={() => setInput('请逐条解释当前流程的触发条件、分支和最终结果。')}
            >
              解释当前流程
            </button>
          ) : (
            canChangeCoupon && (
              <button className="aiHint" onClick={() => setInput('把券面额改为 30 元')}>
                修改券面额
              </button>
            )
          ))}
        {!turns.length && !review && (
          <button
            className="aiHint"
            onClick={() => {
              setSource('cases')
              setInput(store.getState().saved.brief)
            }}
          >
            生成边界用例 · 会员满额礼
          </button>
        )}
        {turns.map((t, i) => (
          <article key={i}>
            <p className="aiQuestion">{t.instruction}</p>
            {t.state !== 'active' && <Progress turn={t} />}
            {t.state === 'error' && (
              <div className="aiFailure">
                <p className="aiWarning" role="alert">
                  {t.error}
                </p>
                <button type="button" disabled={busy} onClick={() => void send(t)}>
                  <RotateCw size={14} aria-hidden />
                  重新生成
                </button>
                <small>
                  {t.review ? '按原预审目标' : '按当前画布'}
                  {t.source === 'model' && ' · ' + session?.modelLabel}
                </small>
              </div>
            )}
            {t.answer && <p>{t.answer}</p>}
            {t.state === 'active' && <Progress turn={t} />}
            {t.sample && (
              <button
                className="aiHint"
                onClick={() => previewCase(simulationExample.parse(t.sample), t.instruction)}
              >
                在沙箱核对预期
              </button>
            )}
            {t.citations?.map((item) => (
              <Reference item={item} key={item.id + '-' + item.ordinal} />
            ))}
            {t.patch && t.messageId && (
              <Preview
                patch={t.patch}
                id={t.messageId}
                store={store}
                preview={preview}
                showPreview={showPreview}
              />
            )}
            {t.call && <CallDetails call={t.call} />}
          </article>
        ))}
      </div>
      <form
        hidden={library}
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        {!busy && source === 'demo' && session?.available && (
          <div className="aiMode">
            <small>{review ? '演示仅预审会员满额礼' : '更多活动可用模型编排'}</small>
            <button type="button" onClick={() => setSource('model')}>
              切换到模型
            </button>
          </div>
        )}
        {review && (
          <div>
            <small>
              {review.runId ? '结合报告 ' + review.runId.slice(0, 6) : '核对当前画布'} ·
              {review.runId && reviewTarget?.brief === ''
                ? '历史报告未保存原文，请重新填写'
                : '请确认原文'}
            </small>
            <button
              type="button"
              onClick={() => {
                setReview(undefined)
                setInput('')
              }}
            >
              取消预审
            </button>
          </div>
        )}
        <textarea
          aria-label="给助手的指令"
          rows={3}
          placeholder={
            source === 'cases'
              ? '请粘贴会员满额礼的规则原文…'
              : review
                ? '请粘贴独立的活动规则原文…'
                : '描述活动规则或想调整的条件…'
          }
          maxLength={2000}
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <div>
          <select
            aria-label="回复来源"
            disabled={busy}
            value={source}
            onChange={(e) => setSource(e.target.value as AiInput['source'])}
          >
            <option value="demo">预置演示</option>
            {!review && <option value="knowledge">知识库问答</option>}
            {!review && <option value="cases">生成边界用例 · 会员满额礼</option>}
            <option value="model" disabled={!session?.available}>
              {session?.modelLabel ?? '模型服务'}
            </option>
          </select>
          {busy ? (
            <button key="stop" type="button" onClick={stop}>
              <Square size={13} />
              停止
            </button>
          ) : (
            <button key="send" className="primary" disabled={!session || !input.trim()}>
              <ArrowUp size={14} />
              {review ? '开始预审' : '发送'}
            </button>
          )}
        </div>
      </form>
    </aside>
  )
}
function Preview({
  patch,
  id,
  store,
  preview,
  showPreview,
}: PreviewProps & {
  patch: DraftProposal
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
  async function decide(decision: 'reject' | 'apply') {
    setBusy(true)
    try {
      const reply = await api(
        '/ai/proposals/' + id + '/decision',
        decision === 'apply'
          ? { decision, document: doc, revision: saved.revision }
          : { decision },
      )
      if (decision === 'reject') {
        setResult('已拒绝，未修改画布。')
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
          <button disabled={busy} onClick={() => void decide('reject')}>
            拒绝
          </button>
          <button
            disabled={busy || (!!preview && preview !== patch)}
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
