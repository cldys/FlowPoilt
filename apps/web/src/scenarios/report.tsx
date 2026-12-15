import { registry, type Scene, type SceneRun } from '@flowpilot/contracts'
export function Report({ scene, run }: { scene: Scene; run: SceneRun | null }) {
  const example = scene.seed.sample
  return (
    <section className="scBox">
      <h2>{run ? '本轮轨迹' : '初始数据'}</h2>
      <p>仅使用合成数据。分类与文案均为预置模拟，不调用真实模型。</p>
      {(run?.events ?? example.events).map((e) => {
        const job = run?.state.jobs.find((j) => j.eventId === e.eventId)
        return (
          <div className="scEntry" key={e.eventId}>
            <strong>
              {e.userId} ·{' '}
              {e.type === 'order.paid'
                ? e.orderId + ' · ¥' + e.paidAmountFen / 100
                : e.type === 'manual'
                  ? '手动触发'
                  : e.type === 'user.login'
                    ? '登录'
                    : '注册'}
            </strong>
            <span>{job?.reason ?? (job?.nodeId ? '等待中' : '')}</span>
            <p>
              {run?.state.steps
                .filter((t) => t.eventId === e.eventId)
                .map((t) => registry[t.type].label)
                .join(' → ')}
            </p>
            {run?.state.actions
              .filter((a) => a.eventId === e.eventId)
              .map((a) => (
                <p key={a.nodeId}>
                  {a.outcome} ·{' '}
                  {a.kind === 'sms'
                    ? a.message
                    : a.kind === 'coupon'
                      ? a.amountFen / 100 + ' 元券'
                      : a.points + ' 积分'}
                </p>
              ))}
            {run?.assertions
              ?.find((a) => a.eventId === e.eventId)
              ?.differences.map((d) => (
                <p className="scBad" key={d.field}>
                  {d.message}
                </p>
              ))}
          </div>
        )
      })}
    </section>
  )
}
