import { registry, type Scene, type SceneRun } from '@flowpilot/contracts'
export function Report({ scene, run }: { scene: Scene; run: SceneRun | null }) {
  const example = scene.seed.sample
  return (
    <section className="scBox">
      <h2>{run ? '本轮轨迹' : '初始数据'}</h2>
      <p>仅使用合成数据。分类与文案均为预置模拟，不调用真实模型。</p>
      {scene.code === 'S06' && run && (
        <div className="scAdvice">
          <strong>
            {run.done
              ? '积分已恢复'
              : run.meta.mode === 'exhaust'
                ? '重试耗尽 · 停在积分节点'
                : '首次超时 · 等待恢复'}
          </strong>
          <p>只影响本轮。恢复从积分节点继续，保留发券回执。</p>
          {run.state.steps
            .filter((x) => x.type === 'points')
            .map((x, i) => (
              <p key={i}>
                积分请求 {i + 1} · {x.error ?? x.outcome}
              </p>
            ))}
        </div>
      )}
      {(run?.events ?? example.events).map((e) => {
        const user = example.initialState.users.find((u) => u.userId === e.userId)
        const label =
          scene.code === 'S02'
            ? 'LV' + user?.level
            : scene.code === 'S04' && e.type === 'manual'
              ? '未登录 ' +
                (Date.parse(example.initialState.startAt) - Date.parse(user!.lastLogin!) ===
                30 * 86400000
                  ? '整 30 天'
                  : '30 天零 1 秒')
              : '手动触发'
        const category = run?.state.steps.find(
          (x) => x.eventId === e.eventId && x.type === 'classify',
        )?.output.category
        const job = run?.state.jobs.find((j) => j.eventId === e.eventId)
        return (
          <div className="scEntry" key={e.eventId}>
            <strong>
              {e.userId} ·{' '}
              {e.type === 'order.paid'
                ? e.orderId + ' · ¥' + e.paidAmountFen / 100
                : e.type === 'manual'
                  ? label
                  : e.type === 'user.login'
                    ? '登录'
                    : '注册'}
            </strong>
            {category && <p>预置分类 · {category}</p>}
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
