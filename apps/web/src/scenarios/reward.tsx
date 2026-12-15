import { useState } from 'react'
import type { Scene, RewardDecision, WorkflowDefinition } from '@flowpilot/contracts'
function fields(d: WorkflowDefinition) {
  const n = d.nodes.find((n) => n.type === 'condition')
  const operator = n?.config.when.rules.find(
    (r) => 'field' in r && r.field === 'paid.paidAmountFen',
  )
  const limit = d.nodes.find((n) => n.type === 'coupon')!.config.limit
  return {
    operator:
      operator && 'field' in operator && operator.operator === 'gt'
        ? ('gt' as const)
        : ('gte' as const),
    limit: limit === 'day' ? ('day' as const) : ('campaign' as const),
  }
}
export function Reward({
  s,
  busy,
  edit,
  repeat,
}: {
  s: Scene
  busy: boolean
  edit: (decision: RewardDecision) => void
  repeat: () => void
}) {
  const initial = fields(s.draft.definition)
  const [op, select] = useState(initial.operator)
  const [limit, set] = useState(initial.limit)
  const [dismissed, dismiss] = useState(false)
  const r = s.current
  const changed = r && JSON.stringify(fields(r.definitionSnapshot)) !== JSON.stringify(initial)
  const repeatable = s.code === 'S03' && r?.state.jobs.some((j) => j.eventId === 'E-O03')
  return (
    <section className="scBox scFix">
      <h2>满额礼 · 当前副本</h2>
      <div className="scRules">
        <label>
          实付金额
          <select
            disabled={busy || !r?.done}
            value={op}
            onChange={(e) => select(e.target.value === 'gt' ? 'gt' : 'gte')}
          >
            <option value="gt">大于 100 元</option>
            <option value="gte">大于等于 100 元</option>
          </select>
        </label>
        <label>
          20 元券限领周期
          <select
            disabled={busy || !r?.done}
            value={limit}
            onChange={(e) => set(e.target.value === 'day' ? 'day' : 'campaign')}
          >
            <option value="day">每天每人一次</option>
            <option value="campaign">活动期间每人一次</option>
          </select>
        </label>
        <button
          className="scBtn"
          disabled={busy || !r?.done || (op === initial.operator && limit === initial.limit)}
          onClick={() => edit({ kind: 'manual', operator: op, limit })}
        >
          保存手动修改
        </button>
      </div>
      {!r?.done && <p>先按当前配置运行，完成后可调整副本。</p>}
      {changed && <p role="status">副本已修改，下面仍是上一轮结果。请重新运行验证。</p>}
      {s.correction &&
        (!dismissed ? (
          <div className="scAdvice">
            <strong>预置修复建议 · 未调用模型</strong>
            {s.correction.map((x) => (
              <p key={x.label}>
                {x.label}　
                <b>
                  {x.from} → {x.to}
                </b>
                　{x.reason}
              </p>
            ))}
            <div className="scActions">
              <button
                className="scBtn"
                disabled={busy}
                onClick={() => {
                  dismiss(true)
                  edit({ kind: 'reject' })
                }}
              >
                拒绝建议
              </button>
              <button
                className="primary"
                disabled={busy}
                onClick={() => edit({ kind: 'accept' })}
              >
                确认应用建议
              </button>
            </div>
          </div>
        ) : (
          <button className="scBtn" disabled={busy} onClick={() => dismiss(false)}>
            重新查看预置建议
          </button>
        ))}
      {repeatable && (
        <div className="scActions">
          <button className="scBtn" disabled={busy} onClick={repeat}>
            重复投递 O03
          </button>
          <p>已拦截 {r?.meta.duplicateCount ?? 0} 次重复支付事件 · E-O03</p>
        </div>
      )}
    </section>
  )
}
