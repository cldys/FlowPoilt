import { BadRequestException } from '@nestjs/common'
import {
  sceneDay,
  type parseSceneRule,
  type SimulationExample,
  type Expectation,
} from '@flowpilot/contracts'

const day = 86400000

// Validate the proposed answer against the brief, before seeing any actual run.
// One new ledger per scene, with equal timestamps kept in the supplied order.
export function verifySceneAnswers(
  rule: ReturnType<typeof parseSceneRule>,
  { initialState, events, expected }: SimulationExample,
) {
  if (!rule.kind) return
  const claimed = new Set<string>()
  let stock = initialState.openingStock
  const answers = new Map(expected?.map((answer) => [answer.eventId, answer]))
  for (const event of events) {
    const answer = answers.get(event.eventId)
    if (!answer) continue // Trigger coverage is enforced by prepare().
    const { userId, occurredAt } = event
    const user = initialState.users.find((u) => u.userId === userId)!
    const start = Date.parse(occurredAt)
    const key =
      rule.kind === 'reward' && rule.daily ? userId + '/' + sceneDay(occurredAt) : userId
    const canClaim = stock > 0 && !claimed.has(key)
    let coupon = 0
    let points = 0
    let sms = 0
    let reason: string | undefined
    let due = start
    switch (rule.kind) {
      case 'reward':
        if (
          canClaim &&
          user.isMember &&
          event.type === 'order.paid' &&
          event.paidAmountFen >= rule.threshold
        )
          coupon = rule.coupon
        break
      case 'levels': {
        const level = user.level ?? 0
        if (canClaim && user.isMember)
          coupon = rule.coupons[level >= rule.high ? 2 : level >= rule.low ? 1 : 0]!
        break
      }
      case 'bundle':
        if (canClaim) {
          coupon = rule.coupon
          points = rule.points
          sms = 1
        }
        break
      case 'welcome': {
        if (canClaim) coupon = rule.coupon
        due += rule.seconds * 1000
        const paid = (order: { userId: string; occurredAt: string }) =>
          order.userId === userId &&
          Date.parse(order.occurredAt) >= start &&
          Date.parse(order.occurredAt) <= due
        if (
          events.some((e) => e.type === 'order.paid' && paid(e)) ||
          initialState.orders?.some(paid)
        )
          points = rule.points
        else sms = 1
        break
      }
      case 'recall': {
        const visits = events
          .filter(
            (e) =>
              e.userId === userId && (e.type === 'user.login' || e.type === 'user.registered'),
          )
          .map((e) => Date.parse(e.occurredAt))
        const last = Math.max(
          Date.parse(user.lastLogin ?? initialState.startAt),
          ...visits.filter((t) => t <= start),
        )
        if (start - last > rule.days * day) {
          sms = 1
          reason = visits.some((t) => t > start && t <= start + rule.wait * day)
            ? '召回成功'
            : '未召回'
        } else reason = '无需召回'
        break
      }
    }
    const actions: NonNullable<Expectation['actions']> = []
    if (coupon) {
      stock--
      claimed.add(key)
      actions.push({ kind: 'coupon' })
    }
    if (points) actions.push({ kind: 'points' })
    if (sms) actions.push({ kind: 'sms' })
    const timed = rule.kind === 'welcome'
    const ordered = rule.kind === 'bundle' && coupon > 0
    if (
      answer.couponsFen.length !== Number(Boolean(coupon)) ||
      (coupon && answer.couponsFen[0] !== coupon) ||
      answer.points !== points ||
      (answer.pointEntries !== undefined && answer.pointEntries !== Number(Boolean(points))) ||
      answer.sms !== sms ||
      (reason !== undefined && answer.reason !== reason) ||
      ((timed || ordered) && !answer.actions) ||
      (answer.actions && answer.actions.length !== actions.length) ||
      answer.actions?.some(
        ({ kind, at }, i) =>
          kind !== actions[i]?.kind ||
          (at ? Date.parse(at) !== (kind === 'coupon' ? start : due) : timed),
      )
    )
      throw new BadRequestException(
        '事件 ' +
          event.eventId +
          ' 的预期与活动原文不符，请核对资格、限领、库存、奖励或动作时刻后重新生成。',
      )
  }
}
