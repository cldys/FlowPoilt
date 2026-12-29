import { sameCouponAmounts } from '@flowpilot/contracts'
import type {
  AssertionResult,
  Expectation,
  SimulationStep,
  SimulationState,
  SimulationEvent,
} from '@flowpilot/contracts'

function timeDifference(ms: number) {
  const seconds = Math.abs(ms) / 1000
  const value =
    seconds % 3600 === 0
      ? seconds / 3600 + ' 小时'
      : seconds % 60 === 0
        ? seconds / 60 + ' 分钟'
        : seconds + ' 秒'
  return (ms < 0 ? '提前 ' : '延迟 ') + value
}

// This evaluator consumes receipts and traces. It never executes a definition.
export function assess(
  state: SimulationState,
  events: SimulationEvent[],
  expected?: Expectation[] | null,
): AssertionResult[] | null {
  if (!expected || !state.done) return null
  return state.jobs.map((job) => {
    const eventId = job.eventId
    const event = events.find((e) => e.eventId === eventId)!
    const wanted = expected.find((e) => e.eventId === eventId)!
    const steps = state.steps.filter((s) => s.eventId === eventId)
    const actions = state.actions.filter((a) => a.eventId === eventId)
    const coupons = actions.flatMap((a) =>
      a.kind === 'coupon' && a.outcome === '已发放' ? [a] : [],
    )
    const points = actions.flatMap((a) => (a.kind === 'points' ? [a.points] : []))
    const actual: Expectation = {
      eventId,
      userId: event.userId,
      ...(event.type === 'order.paid' ? { orderId: event.orderId } : {}),
      couponsFen: coupons.map((a) => a.amountFen),
      points: points.reduce((a, p) => a + p, 0),
      pointEntries: points.length,
      sms: actions.filter((a) => a.kind === 'sms').length,
      path: steps.map((s) => s.type),
      reason: job.reason,
    }
    const differences: AssertionResult['differences'] = []
    const first = steps[0]!,
      last = steps.at(-1)!
    const issue = (field: string, message: string, step: SimulationStep = last) =>
      differences.push({ field, message, nodeId: step.nodeId })
    const branch = steps
      .slice()
      .reverse()
      .find((s) => s.type === 'condition')
    const coupon = steps.find((s) => s.type === 'coupon')
    if (job.error) issue('error', job.error)
    if (actual.userId !== wanted.userId || actions.some((a) => a.userId !== wanted.userId))
      issue('userId', '用户与预期不符', first)
    if (actual.orderId !== wanted.orderId) issue('orderId', '订单编号与预期不符', first)
    const missing = actual.couponsFen.length < wanted.couponsFen.length
    const extra = actual.couponsFen.length > wanted.couponsFen.length
    if (missing) {
      const amountCheck = steps
        .slice()
        .reverse()
        .find(
          (s) =>
            s.type === 'condition' &&
            Object.keys(s.variables).some((k) => k.endsWith('.paidAmountFen')),
        )
      issue(
        'couponsFen',
        coupon
          ? '漏发 · ' + coupon.outcome
          : amountCheck
            ? '漏发 · 检查实付金额判断'
            : '漏发 · 检查奖励路径',
        coupon ?? amountCheck ?? branch,
      )
    } else if (extra) {
      const duplicate = coupons.some(
        (c) =>
          c.limitKey.startsWith('day/') &&
          state.actions.some(
            (a) =>
              a.kind === 'coupon' &&
              a.userId === c.userId &&
              a.template === c.template &&
              a.outcome === '已发放' &&
              a.at < c.at,
          ),
      )
      issue(
        'couponsFen',
        duplicate ? '多发 · 检查限领周期' : '多发 · 检查发券条件',
        coupon ?? branch,
      )
    } else if (!sameCouponAmounts(actual.couponsFen, wanted.couponsFen))
      issue('couponsFen', '券面额不符', coupon)
    if (
      actual.points !== wanted.points ||
      (wanted.pointEntries !== undefined && actual.pointEntries !== wanted.pointEntries)
    )
      issue('points', '积分或入账次数不符', steps.find((s) => s.type === 'points') ?? branch)
    if (actual.sms !== wanted.sms)
      issue('sms', '短信条数不符', steps.find((s) => s.type === 'sms') ?? branch)
    if (wanted.actions) {
      const delivered = actions.filter((a) => a.kind !== 'coupon' || a.outcome === '已发放')
      actual.actions = delivered.map((a) => ({
        kind: a.kind,
        at: new Date(a.at).toISOString(),
      }))
      let orderMismatch = false
      for (let i = 0; i < Math.max(wanted.actions.length, delivered.length); i++) {
        const receipt = delivered[i]
        const target = wanted.actions[i]
        const step = steps.find((s) => s.nodeId === receipt?.nodeId)
        if (!receipt || !target || receipt.kind !== target.kind) {
          if (!orderMismatch) issue('actions', '奖励或通知的动作顺序与预期不符', step)
          orderMismatch = true
          continue
        }
        if (target.at) {
          const delta = receipt.at - Date.parse(target.at)
          const label = { coupon: '发券', points: '积分入账', sms: '短信发送' }[target.kind]
          if (delta) issue('at', label + timeDifference(delta), step)
        }
      }
    }
    if (wanted.path) {
      const index = steps.findIndex((s, i) => s.type !== wanted.path![i])
      if (index >= 0 || steps.length !== wanted.path.length)
        issue(
          'path',
          '执行路径不符',
          steps[index - 1]?.type === 'condition' ? steps[index - 1] : steps[index],
        )
    }
    if (wanted.endNodeId && wanted.endNodeId !== last.nodeId)
      issue(
        'reason',
        '结束分支不符 · 预期 ' + wanted.endNodeId + '，实际 ' + last.nodeId,
        branch,
      )
    else if (wanted.reason !== undefined && wanted.reason.trim() !== actual.reason?.trim())
      issue('reason', '结束原因不符')
    return { eventId, actual, differences }
  })
}
