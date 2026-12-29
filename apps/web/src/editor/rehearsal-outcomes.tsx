import {
  checkText,
  rehearsalBranches,
  registry,
  type RehearsalResult,
  type RehearsalRun,
  type RehearsalScene,
  type RehearsalCheck,
} from '@flowpilot/contracts'
import { time } from './rehearsal-history'
import { behavior } from './rehearsal-scenes'

export const resultsOrder = {
  failed: '失败',
  risk: '潜在风险',
  unverified: '未验证',
  passed: '通过',
  pending: '未完成',
}
export const changesLabel = {
  fixed: '已修复',
  newFailure: '新增偏差',
  stillFailed: '仍存在',
  edited: '已改写',
  added: '新增场景',
  changed: '需重新核对',
  same: '核对结论不变',
}
export function conclusion(r: RehearsalResult, ai = false) {
  if (r.status === 'failed') return '失败 · 执行异常'
  if (r.verdict === 'failed')
    return r.checks?.some((c) => c.kind === 'objective' && c.status === 'failed')
      ? '失败 · 执行检查失败'
      : '失败 · 不符合预期'
  if (r.verdict === 'risk') return '潜在风险 · 待确认'
  if (r.verdict === 'unverified') return '未验证'
  if (r.verdict === 'passed' && ai && !r.checks?.some((c) => c.carried || c.decision))
    return '通过 · 符合预期'
  if (r.verdict === 'passed')
    return r.checks?.some((c) => c.kind !== 'objective')
      ? '通过 · 业务核对'
      : r.checks?.some((c) => c.message.includes('库存检查'))
        ? '通过 · 库存检查'
        : '通过 · 执行检查'
  return '未完成'
}
export function Branches({ run }: { run: RehearsalRun }) {
  const rows = rehearsalBranches(run)
  if (!rows.length) return <p>本次流程没有条件出口。</p>
  return (
    <>
      <div className="rhBasis">
        实际走到 {rows.filter((b) => b.hits).length} / {rows.length} 个条件出口 ·
        到达只代表走过此路径
      </div>
      {rows.map((b) => {
        const node = run.definitionSnapshot.nodes.find((n) => n.id === b.target)
        return (
          <div className="rhLine" key={b.nodeId + b.port}>
            <b>
              {b.nodeId} · {b.port === 'yes' ? '满足' : '不满足'}
            </b>
            <span className="rhFill">→ {node ? registry[node.type].label : '结束'}</span>
            {b.hits ? '走过 ' + b.hits + ' 次' : '未到达'}
          </div>
        )
      })}
    </>
  )
}
export function actual(result: RehearsalResult, id: string) {
  const { steps, actions, jobs } = result.state
  const path = steps
    .filter((s) => s.eventId === id && s.type === 'condition')
    .map((s) => (s.port === 'yes' ? '满足' : '不满足'))
  const list = actions
    .filter((a) => a.eventId === id)
    .map(
      (a) =>
        a.userId +
        ' · ' +
        (a.kind === 'coupon'
          ? a.template + ' ' + a.amountFen / 100 + ' 元券'
          : a.kind === 'points'
            ? a.points + ' 积分'
            : '短信') +
        ' ' +
        a.outcome +
        '（' +
        time(a.at) +
        '）',
    )
  return [
    ...path,
    list.length ? list.join('、') : '无权益或通知',
    jobs.find((j) => j.eventId === id)?.reason,
  ]
    .filter(Boolean)
    .join(' → ')
}
export function Outcomes({
  row,
  scene,
  previous,
  review,
}: {
  row: RehearsalResult
  scene: RehearsalScene
  previous?: RehearsalResult
  review?: (c: RehearsalCheck) => void
}) {
  if (row.status === 'pending') return null
  const checks = row.checks ?? []
  const passed = checks.filter((c) => c.kind === 'objective' && c.status === 'passed')
  return (
    <div className="rhOutcomes">
      {scene.sample.events.map((e) => {
        const job = row.state.jobs.find((j) => j.eventId === e.eventId)
        if (!job) return null
        const now = actual(row, e.eventId)
        const prior =
          previous && row.baseline?.input === 'same' ? actual(previous, e.eventId) : undefined
        return (
          <div key={e.eventId}>
            {(!row.assertions || job.error || (prior && prior !== now)) && (
              <span>
                {e.userId} · {behavior(e)} ·{' '}
                {prior && prior !== now && <small>上次 {prior} → 本次 </small>}
                {now}
              </span>
            )}
            {job.error && (
              <span className="rhRed"> · 执行中断，未完成业务核对。请检查异常节点后复测。</span>
            )}
            {checks
              .filter((c) => c.eventId === e.eventId && (c.kind === 'question' || c.field))
              .map((c) => (
                <div key={c.field} className={'rhLine rhAnswer ' + c.status}>
                  <span>
                    {row.state.jobs.length > 1 && (
                      <b>
                        {e.userId} · {e.type === 'order.paid' ? e.orderId : e.eventId} ·{' '}
                      </b>
                    )}
                    {c.message}　实际 {checkText(c.field!, c.actual!)}
                    {c.wanted !== undefined
                      ? '，预期 ' + checkText(c.field!, c.wanted)
                      : c.decision === 'reject'
                        ? ' · 未填写预期'
                        : ''}
                  </span>
                  {c.decision && (
                    <b>
                      {c.decision === 'accept'
                        ? '已确认符合'
                        : c.decision === 'reject'
                          ? '已确认不符合'
                          : '已暂缓'}
                    </b>
                  )}
                  {review && c.kind === 'question' && (
                    <button onClick={() => review(c)}>
                      {c.status === 'risk' ? '去确认' : '更正决定'}
                    </button>
                  )}
                </div>
              ))}
          </div>
        )
      })}
      {checks
        .filter((c) => !c.field && c.kind !== 'expectation' && c.status !== 'passed')
        .map((c, i) => (
          <div className={c.status === 'failed' ? 'rhRed' : ''} key={i}>
            {c.message}
          </div>
        ))}
      {passed.length > 0 && (
        <details>
          <summary>执行检查通过 {passed.length} 项</summary>
          {passed.map((c, i) => (
            <div key={i}>
              {c.eventId} · {c.message}
            </div>
          ))}
        </details>
      )}
    </div>
  )
}
