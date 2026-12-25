import { useState, type FormEvent } from 'react'
import { simulationExample, type SimulationEvent } from '@flowpilot/contracts'
import type { Candidate } from './preflight'

function numberOf(value: string, money = false) {
  if (!(money ? /^\d+(?:\.\d{1,2})?$/ : /^\d+$/).test(value))
    throw Error('金额最多保留两位小数，库存、积分和短信请填写非负整数。')
  return money ? Math.round(Number(value) * 100) : Number(value)
}
const formatTime = (value: string) =>
  new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
const eventName = (event: SimulationEvent) =>
  event.type === 'order.paid'
    ? event.orderId
    : event.type === 'user.registered'
      ? '注册'
      : event.type === 'manual'
        ? '手动触发'
        : '登录'

export function CandidateTable({
  plan,
  apply,
  back,
}: {
  plan: Candidate
  apply: (p: Candidate) => void
  back: () => void
}) {
  const { sample } = plan
  const { users, orders, openingStock } = sample.initialState
  const [error, setError] = useState('')
  const [adjusted, setAdjusted] = useState(plan.adjusted ?? false)
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const get = (key: string) => String(data.get(key) ?? '').trim()
    try {
      const parsed = simulationExample.safeParse({
        ...sample,
        initialState: { ...sample.initialState, openingStock: numberOf(get('stock')) },
        events: sample.events.map((row) =>
          row.type === 'order.paid'
            ? { ...row, paidAmountFen: numberOf(get('amount-' + row.eventId), true) }
            : row,
        ),
        expected: sample.expected!.map((row) => {
          const coupons = get('coupons-' + row.eventId)
          const points = numberOf(get('points-' + row.eventId))
          return {
            ...row,
            points,
            pointEntries:
              row.pointEntries !== undefined && points !== row.points
                ? points
                  ? 1
                  : 0
                : row.pointEntries,
            couponsFen: coupons
              ? coupons.split(/[,，]/).map((v) => numberOf(v.trim(), true))
              : [],
            sms: numberOf(get('sms-' + row.eventId)),
          }
        }),
      })
      if (!parsed.success)
        return setError(
          '请检查输入范围。每笔最多 100 条短信、100 张券，初始库存最多 100 万张。',
        )
      apply({ ...plan, adjusted, sample: parsed.data })
    } catch (err) {
      setError(err instanceof Error ? err.message : '请核对用例数据。')
    }
  }
  return (
    <form onSubmit={submit} onChange={() => setAdjusted(true)}>
      <div className="caseHeader">
        <strong>
          {plan.origin} · {sample.expected?.length} 笔候选
        </strong>
        <label>
          每种券的初始库存{' '}
          <input name="stock" inputMode="numeric" defaultValue={openingStock} />
        </label>
      </div>
      <details>
        <summary>核对原文及起始数据</summary>
        <p>{plan.brief}</p>
        <p>起点 {formatTime(sample.initialState.startAt)}（上海时间）</p>
        {users.map((u) => (
          <p key={u.userId}>
            {u.userId} · {u.isMember ? '会员' : '非会员'}
            {u.level != null ? ' LV' + u.level : ''}
            {u.points != null ? ' · ' + u.points + ' 积分' : ''}
            {u.registeredAt ? ' · 注册 ' + formatTime(u.registeredAt) : ''}
            {u.lastLogin ? ' · 上次登录 ' + formatTime(u.lastLogin) : ''}
          </p>
        ))}
        {orders?.map((o) => (
          <p key={o.orderId}>
            历史订单 {o.orderId} · {o.userId} · ¥{o.paidAmountFen / 100} ·{' '}
            {formatTime(o.occurredAt)}
          </p>
        ))}
      </details>
      <p>
        按原文核对每笔预期。无券请留空，多张券用逗号分隔。调整输入后请同步检查预期和场景说明。
      </p>
      <div className="caseScroll">
        <table aria-label="候选用例">
          <thead>
            <tr>
              <th>事件 / 用户</th>
              <th>{adjusted ? '原始设计' : '检查目的'}</th>
              <th>实付（元）</th>
              <th>预期券额（元）</th>
              <th>预期积分</th>
              <th>短信条数</th>
            </tr>
          </thead>
          <tbody>
            {sample.events.map((row) => {
              const id = row.eventId
              const user = users.find((u) => u.userId === row.userId)!
              const expected = sample.expected?.find((x) => x.eventId === id)
              return (
                <tr key={id}>
                  <td>
                    <strong>
                      {eventName(row)} · {user.userId}
                    </strong>{' '}
                    · {user.isMember ? '会员' : '非会员'}
                    {user.level != null ? ' LV' + user.level : ''}
                    <small>{formatTime(row.occurredAt)}</small>
                  </td>
                  <td>{expected ? plan.purposes[id] : '更新用户或订单数据'}</td>
                  <td>
                    {row.type === 'order.paid' ? (
                      <input
                        aria-label={id + ' 实付金额'}
                        name={'amount-' + id}
                        inputMode="decimal"
                        defaultValue={row.paidAmountFen / 100}
                      />
                    ) : (
                      '—'
                    )}
                  </td>
                  {expected ? (
                    <>
                      <td>
                        <input
                          aria-label={id + ' 预期券额'}
                          name={'coupons-' + id}
                          defaultValue={expected.couponsFen.map((v) => v / 100).join(',')}
                          placeholder="无券"
                        />
                      </td>
                      <td>
                        <input
                          aria-label={id + ' 预期积分'}
                          name={'points-' + id}
                          inputMode="numeric"
                          defaultValue={expected.points}
                        />
                      </td>
                      <td>
                        <input
                          aria-label={id + ' 预期短信'}
                          name={'sms-' + id}
                          inputMode="numeric"
                          defaultValue={expected.sms}
                        />
                      </td>
                    </>
                  ) : (
                    <td colSpan={3}>辅助事件，不单独计分</td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {error && (
        <p role="alert" className="labBad">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="secondary" onClick={back}>
          返回修改规则
        </button>
        <button className="primary" type="submit">
          使用候选用例
        </button>
      </div>
    </form>
  )
}
