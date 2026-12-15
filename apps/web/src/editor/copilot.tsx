import { useEffect, useRef, useState } from 'react'
import { Sparkles, X, ArrowUp, Square } from 'lucide-react'
import { useReactFlow } from '@xyflow/react'
import { Knowledge, Reference } from './knowledge'
import { fitOptions } from './canvas'
import {
  rewardBrief,
  type SimulationExample,
  simulationExample,
  workflowDocument,
  type Proposal,
  type Citation,
  type AiEvent,
  type AiCall,
  type AiInput,
} from '@flowpilot/contracts'
import { api, ApiError } from '../api'
import type { EditorStore } from './model'
import './copilot.css'
type Session = { id: string; available: boolean; modelLabel: string; cloudSearch: boolean }
type Turn = {
  instruction: string
  source: AiInput['source']
  answer: string
  tool?: string
  call?: AiCall
  messageId?: string
  patch?: Proposal
  sample?: SimulationExample
  citations?: Citation[]
  state: 'active' | 'done' | 'error'
}
async function messages(
  id: string,
  input: AiInput,
  signal: AbortSignal,
  emit: (e: AiEvent) => void,
) {
  const res = await fetch('/api/ai/sessions/' + id + '/messages', {
    signal,
    method: 'POST',
    headers: { 'X-FlowPilot': 'web', 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!res.ok || !res.body) throw new ApiError(res.status)
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) throw Error()
    const frames = (buffer + value).split('\n\n')
    buffer = frames.pop()!
    for (const frame of frames) {
      if (!frame.startsWith('data: ')) continue
      const event: AiEvent = JSON.parse(frame.slice(6))
      signal.throwIfAborted()
      emit(event)
      if (event.type === 'done' || event.type === 'error') return
    }
  }
}
export function Copilot({
  store,
  open,
  reviewTarget,
  previewCase,
  close,
}: {
  store: EditorStore
  open: boolean
  reviewTarget?: { runId: string }
  previewCase: (sample: SimulationExample) => void
  close: () => void
}) {
  const [session, setSession] = useState<Session>()
  const [library, setLibrary] = useState(false)
  const [error, setError] = useState('')
  const [source, setSource] = useState<AiInput['source']>('demo')
  const [input, setInput] = useState('')
  const [review, setReview] = useState<AiInput['review']>()
  function startReview(target: AiInput['review']) {
    setLibrary(false)
    setReview(target)
    setSource((s) => (s === 'knowledge' || s === 'cases' ? 'demo' : s))
    setInput(store.getState().saved.brief)
  }
  useEffect(() => {
    if (reviewTarget) startReview(reviewTarget)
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
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [turns, open])
  function update(fn: (turn: Turn) => Turn) {
    setTurns((list) => [...list.slice(0, -1), fn(list.at(-1)!)])
  }
  function stop() {
    active.current?.abort()
    active.current = null
    update((t) => ({ ...t, state: 'error', answer: '已停止，未修改画布。' }))
  }
  async function send() {
    if (!session || !input.trim() || active.current) return
    const controller = new AbortController()
    active.current = controller
    const { doc, saved } = store.getState()
    const instruction = input.trim()
    setReview(undefined)
    setInput('')
    setTurns((list) => [...list, { instruction, source, answer: '', state: 'active' }])
    try {
      await messages(
        session.id,
        { instruction, document: doc, revision: saved.revision, source, review },
        controller.signal,
        (event) => {
          update((t) => {
            switch (event.type) {
              case 'tool':
                return { ...t, tool: event.text }
              case 'text':
                return { ...t, answer: t.answer + event.text }
              case 'error':
                return { ...t, state: 'error', answer: event.text }
              case 'done':
                return {
                  ...t,
                  state: 'done',
                  call: event.call,
                  patch: event.patch,
                  citations: event.citations,
                  sample: event.sample,
                  messageId: event.messageId,
                }
            }
          })
        },
      )
    } catch (e) {
      if (!controller.signal.aborted)
        update((t) => ({
          ...t,
          state: 'error',
          answer:
            e instanceof ApiError && e.status === 409
              ? '草稿修订已过期，请重新打开并核对。'
              : '回复中断或画布配置无效，请校验后重试。',
        }))
    } finally {
      if (active.current === controller) active.current = null
    }
  }
  return (
    <aside
      style={open ? undefined : { display: 'none' }}
      className="inspector copilot"
      aria-label="编排助手"
    >
      <div className="panelTitle">
        <Sparkles size={17} />
        <h2>Copilot</h2>
        <button disabled={busy} onClick={() => startReview({})}>
          规则预审
        </button>
        <button onClick={() => setLibrary(!library)}>{library ? '返回对话' : '知识库'}</button>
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
              : session.available
                ? '可切换至' + session.modelLabel + '。'
                : '模型不可用，可使用预置演示。')}{' '}
          助手无权审批、发布或发放权益。
          {session?.cloudSearch && ' 云端问答会将问题与获准原句交给已启用的模型。'}
        </p>
        {!turns.length && !review && (source === 'demo' || source === 'model') && (
          <button className="aiHint" onClick={() => setInput('检查当前画布的流程结构')}>
            检查当前画布的流程结构
          </button>
        )}
        {!turns.length && !review && (source === 'demo' || source === 'model') && (
          <button
            className="aiHint"
            onClick={() =>
              setInput(
                store.getState().doc.definition.nodes.length
                  ? '只把金额门槛调到 150 元'
                  : rewardBrief,
              )
            }
          >
            {store.getState().doc.definition.nodes.length ? '修改实付门槛' : '生成会员满额礼'}
          </button>
        )}
        {!turns.length && !review && (
          <button
            className="aiHint"
            onClick={() => {
              setSource('cases')
              setInput(store.getState().saved.brief)
            }}
          >
            生成边界用例
          </button>
        )}
        {turns.map((t, i) => (
          <article key={i}>
            <p className="aiQuestion">{t.instruction}</p>
            <small>
              {t.source === 'cases'
                ? '规则生成'
                : t.citations || t.source === 'knowledge'
                  ? '知识库原文'
                  : t.source === 'demo'
                    ? '预置演示'
                    : session?.modelLabel}{' '}
              · {t.tool ?? '准备中'}
            </small>
            <p className={t.state === 'error' ? 'aiWarning' : ''}>{t.answer || '正在处理…'}</p>
            {t.sample && (
              <button
                className="aiHint"
                onClick={() => previewCase(simulationExample.parse(t.sample))}
              >
                在沙箱核对预期
              </button>
            )}
            {t.citations?.map((item) => (
              <Reference item={item} key={item.id + '-' + item.ordinal} />
            ))}
            {t.patch && t.messageId && (
              <Preview patch={t.patch} id={t.messageId} store={store} close={close} />
            )}
            {t.call && (
              <details>
                <summary>调用明细 · {t.call.elapsedMs} ms</summary>
                {t.call.model} · {t.call.promptVersion} · 第 {t.call.attempt} 次<br />
                请求 {t.call.id}
                <br />
                供应方 {t.call.providerId ?? '未知'}
                <br />
                输入 {t.call.inputTokens ?? '未知'} · 输出 {t.call.outputTokens ?? '未知'}
              </details>
            )}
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
        {review && (
          <div>
            <small>
              {review.runId ? '结合报告 ' + review.runId.slice(0, 6) : '核对当前画布'} ·
              请确认原文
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
            review || source === 'cases'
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
            {!review && <option value="cases">生成边界用例</option>}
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
  close,
}: {
  patch: Proposal
  id: string
  store: EditorStore
  close: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const flow = useReactFlow()
  async function decide(decision: 'reject' | 'apply') {
    const { doc, saved } = store.getState()
    setBusy(true)
    const conflict = '草稿或提案已变化，请重新核对后生成新提案。'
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
      setResult('已应用到画布，可撤销。请独立复测并保存。')
    } catch (e) {
      setResult(
        e instanceof ApiError && e.status === 409 ? conflict : '操作失败。请重新生成提案。',
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="aiProposal">
      <strong>变更预览 · 修订 {patch.revision}</strong>
      {patch.changes.map((item, i) => (
        <div key={i}>
          <button
            title={'定位节点 · ' + item.nodeId}
            disabled={!patch.before.layout[item.nodeId]}
            onClick={() => {
              const pos = store.getState().doc.layout[item.nodeId]
              if (pos) {
                if (window.matchMedia('(max-width:960px)').matches) close()
                store.getState().select(item.nodeId)
                void flow.setCenter(pos.x + 105, pos.y + 35, { zoom: 1, duration: 200 })
              }
            }}
          >
            {item.label} {patch.before.layout[item.nodeId] ? '↗' : ''}
          </button>
          <span className="aiChange">
            {item.from !== '—' && (
              <>
                <s>{item.from}</s> →{' '}
              </>
            )}
            <b>{item.to}</b>
          </span>
          {item.reason && <p>{item.reason}</p>}
        </div>
      ))}
      {result ? (
        <p role="status">{result}</p>
      ) : (
        <footer>
          <button disabled={busy} onClick={() => void decide('reject')}>
            拒绝
          </button>
          <button disabled={busy} className="primary" onClick={() => void decide('apply')}>
            确认应用
          </button>
        </footer>
      )}
    </section>
  )
}
