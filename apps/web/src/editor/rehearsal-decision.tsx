import { useRef, useState } from 'react'
import {
  checkText,
  registry,
  type RehearsalRun,
  type RehearsalScene,
  type RehearsalCheck,
  type ReviewInput,
  type ReviewField,
} from '@flowpilot/contracts'
import { api, ApiError } from '../api'
import { Dialog } from './transfer'
import { accessLost, time } from './rehearsal-history'
import { behavior } from './rehearsal-scenes'

const choices = { accept: '符合预期', reject: '不符合预期', defer: '稍后处理' }
const labels = {
  couponsFen: '应发券面额（元）',
  sms: '应发短信数',
  points: '应赠积分',
  reason: '应有结束原因',
}

function parse(field: ReviewField, text: string) {
  if (!text.trim()) return
  if (field === 'reason') return text.trim()
  if (field === 'couponsFen') {
    if (text.trim() === '0') return []
    const values = text.trim().split(/[，、,\s]+/)
    if (values.some((v) => !/^\d+(\.\d{1,2})?$/.test(v) || Number(v) <= 0))
      throw Error('请填正数，最多两位小数。不发券请填 0。')
    return values.map((v) => Math.round(Number(v) * 100))
  }
  if (!/^\d+$/.test(text.trim())) throw Error('请填写非负整数。')
  return Number(text)
}

export function Decision({
  run,
  scene,
  check,
  onReview,
  close,
  denied,
}: {
  run: RehearsalRun
  scene: RehearsalScene
  check: RehearsalCheck
  onReview: (r: RehearsalRun) => void
  close: () => void
  denied: () => void
}) {
  const [reject, show] = useState(false)
  const [text, set] = useState('')
  const [saving, wait] = useState(false)
  const [error, warn] = useState('')
  const [conflict, stale] = useState(false)
  const request = useRef<ReviewInput | undefined>(undefined)
  const field = check.field!
  const actual = checkText(field, check.actual!)
  const event = scene.sample.events.find((e) => e.eventId === check.eventId)!
  const result = run.results.find((r) => r.sceneId === scene.id)!
  const trail = result.state.steps.filter((s) => s.eventId === event.eventId)
  const history =
    run.reviews?.filter(
      (r) => r.eventId === event.eventId && r.field === field && r.sceneId === scene.id,
    ) ?? []
  const url = '/rehearsals/runs/' + run.id
  async function submit(decision?: ReviewInput['decision']) {
    if (saving) return
    wait(true)
    warn('')
    try {
      const expected = decision === 'reject' ? parse(field, text) : undefined
      if (decision && (!request.current || request.current.decision !== decision)) {
        request.current = {
          requestId: crypto.randomUUID(),
          version: run.version,
          sceneId: scene.id,
          eventId: event.eventId,
          decision,
          field,
          expected,
        }
      }
      const data: RehearsalRun = decision
        ? await api(url + '/reviews', request.current)
        : await api(url)
      onReview(data)
      close()
    } catch (e) {
      if (accessLost(e)) return denied()
      if (e instanceof ApiError && e.status === 409) stale(true)
      warn(
        e instanceof ApiError
          ? e.detail || '决定未能保存，请重试。'
          : e instanceof TypeError
            ? '连接中断，请重试保存。'
            : e instanceof Error
              ? e.message
              : '保存失败，请重试。',
      )
    } finally {
      wait(false)
    }
  }
  return (
    <Dialog
      title={history.length ? '核对与更正决定' : '确认潜在风险'}
      close={() => {
        if (!saving) close()
      }}
    >
      <div className="rhDecision">
        <h3>{check.message}</h3>
        <dl>
          <dt>本次输入</dt>
          <dd>
            {scene.name} · {event.userId} ·{' '}
            {event.type === 'order.paid' ? event.orderId : event.eventId} · {behavior(event)} ·{' '}
            {time(event.occurredAt)}
          </dd>
          <dt>实际路径</dt>
          <dd>
            {trail
              .map(
                (s) =>
                  registry[s.type].label +
                  (s.port === 'no' ? '（不满足）' : s.port === 'yes' ? '（满足）' : ''),
              )
              .join(' → ')}
          </dd>
          <dt>实际结果</dt>
          <dd>
            <b>{actual}</b>
          </dd>
        </dl>
        {history.map((h) => (
          <div className="rhHistoryNote" key={h.requestId}>
            {time(h.at)} · 本人 · {choices[h.decision]}
            {h.expected !== undefined && ' · 预期 ' + checkText(field, h.expected)}
          </div>
        ))}
        <p>只核对这笔事件的当前结果。明确的预期将用于本组相同输入的复测。不会自动修改流程。</p>
        {reject && (
          <label>
            {labels[field]}
            <input
              autoFocus
              maxLength={120}
              value={text}
              disabled={saving}
              onChange={(e) => {
                set(e.target.value)
                request.current = undefined
                warn('')
              }}
              placeholder="可选，暂不填写时复测仍需核实"
            />
            {field === 'couponsFen' && <small>多张券用逗号分隔，不发券填 0。</small>}
          </label>
        )}
        {error && (
          <div className="rhRed" role="alert">
            {error}
          </div>
        )}
        <div className="rhLine">
          {conflict ? (
            <button disabled={saving} onClick={() => void submit()}>
              刷新确认记录
            </button>
          ) : reject ? (
            <>
              <button
                disabled={saving}
                onClick={() => {
                  show(false)
                  warn('')
                }}
              >
                返回
              </button>
              <button
                disabled={saving}
                className="primary"
                onClick={() => void submit('reject')}
              >
                保存决定
              </button>
            </>
          ) : (
            <>
              <button disabled={saving} onClick={() => void submit('defer')}>
                稍后处理
              </button>
              <span className="rhFill" />
              <button
                disabled={saving}
                onClick={() => {
                  show(true)
                  warn('')
                }}
              >
                不符合预期
              </button>
              <button
                disabled={saving}
                className="primary"
                onClick={() => void submit('accept')}
              >
                符合预期
              </button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  )
}
