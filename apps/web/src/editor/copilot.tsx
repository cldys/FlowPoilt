import { useEffect, useRef, useState } from 'react'
import { Sparkles, X, ArrowUp, Square } from 'lucide-react'
import { type AiEvent, type AiCall, type AiInput } from '@flowpilot/contracts'
import { api, ApiError } from '../api'
import type { EditorStore } from './model'
import './copilot.css'
type Session = { id: string; available: boolean }
type Turn = {
  instruction: string
  source: AiInput['source']
  answer: string
  tool?: string
  call?: AiCall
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
  close,
}: {
  store: EditorStore
  open: boolean
  close: () => void
}) {
  const [session, setSession] = useState<Session>()
  const [error, setError] = useState('')
  const [source, setSource] = useState<AiInput['source']>('demo')
  const [input, setInput] = useState('')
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
    setInput('')
    setTurns((list) => [...list, { instruction, source, answer: '', state: 'active' }])
    try {
      await messages(
        session.id,
        { instruction, document: doc, revision: saved.revision, source },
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
                return { ...t, state: 'done', call: event.call }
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
  if (!open) return null
  return (
    <aside className="inspector copilot" aria-label="编排助手">
      <div className="panelTitle">
        <Sparkles size={17} />
        <h2>Copilot</h2>
        <button aria-label="关闭助手" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <div className="aiLog" ref={log} role="log">
        <h3>一起检查营销流程</h3>
        <p>
          {error ||
            (!session
              ? '正在建立会话…'
              : session.available
                ? '可切换本地模型。'
                : '模型不可用，可使用预置演示。')}{' '}
          助手无权审批、发布或发放权益。
        </p>
        {!turns.length && (
          <button className="aiHint" onClick={() => setInput('检查当前画布的流程结构')}>
            检查当前画布的流程结构
          </button>
        )}
        {turns.map((t, i) => (
          <article key={i}>
            <p className="aiQuestion">{t.instruction}</p>
            <small>
              {t.source === 'demo' ? '预置演示' : '本地模型'} · {t.tool ?? '准备中'}
            </small>
            <p className={t.state === 'error' ? 'aiWarning' : ''}>{t.answer || '正在处理…'}</p>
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
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        <textarea
          aria-label="给助手的指令"
          rows={3}
          placeholder="描述活动规则或想调整的条件…"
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
            <option value="model" disabled={!session?.available}>
              本地模型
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
              发送
            </button>
          )}
        </div>
      </form>
    </aside>
  )
}
