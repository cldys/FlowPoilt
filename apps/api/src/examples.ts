import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  simulationExample,
  simulationTemplateOrder,
  type SimulationEvent,
} from '@flowpilot/contracts'

// The oracle comes from the checked-in acceptance vector, independently of the editor.
export function fiveOrders() {
  const vector = JSON.parse(
    readFileSync(resolve(__dirname, '../../../fixtures/five-orders.json'), 'utf8'),
  )
  const events: Extract<SimulationEvent, { type: 'order.paid' }>[] = vector.events
  const counts: Record<string, number> = vector.expected.correct.newCouponsByOrder
  return simulationExample.parse({
    name: '会员满额礼 · 五笔订单',
    initialState: {
      users: vector.users,
      startAt: events[0]!.occurredAt,
      openingStock: vector.campaign.openingStock,
    },
    events,
    expected: events.map(({ userId, eventId, orderId }) => {
      const issued = counts[orderId] === 1
      const eligible = issued || orderId === 'O05'
      return {
        userId,
        eventId,
        orderId,
        couponsFen: issued ? [vector.campaign.couponValueFen] : [],
        points: 0,
        sms: 0,
        path: ['paid', 'user', 'condition', ...(eligible ? ['coupon'] : []), 'end'],
        reason: issued ? '发券完成' : eligible ? '已领取' : '未达标',
      }
    }),
  })
}

// Ground expected outcomes in the original requirement, independently of the graph.
export function rewardCases(thresholdFen: number, couponFen: number) {
  const sample = fiveOrders()
  const amounts = [
    thresholdFen * 2,
    thresholdFen - 1,
    thresholdFen,
    thresholdFen + 1,
    thresholdFen + 2000,
  ]
  return simulationExample.parse({
    ...sample,
    name: '实付满 ' + thresholdFen / 100 + ' 元 · 会员边界',
    events: sample.events.map((event, i) => ({ ...event, paidAmountFen: amounts[i] })),
    expected: sample.expected!.map(({ eventId, userId, orderId, couponsFen }) => ({
      eventId,
      userId,
      orderId,
      couponsFen: couponsFen.map(() => couponFen),
      points: 0,
      sms: 0,
    })),
  })
}
export function simulationExamples() {
  const startAt = '2026-12-16T10:00:00+08:00'
  const time = (days: number, seconds = 0) =>
    new Date(Date.parse(startAt) + (days * 86400 + seconds) * 1000).toISOString()
  const users = [2, 3, 4, 5].map((level) => ({ userId: 'U0' + level, isMember: true, level }))
  const base = { users, openingStock: 10, startAt }
  const manualEvent = (userId: string) => ({
    userId,
    eventId: 'M-' + userId,
    type: 'manual',
    occurredAt: startAt,
  })
  const manual = users.map(({ userId }) => manualEvent(userId))
  const nonMember = { userId: 'U01', isMember: false, level: 5 }
  const guestEvent = manualEvent(nonMember.userId)
  const registration = users.slice(0, 2).map(({ userId }) => ({
    userId,
    eventId: 'R-' + userId,
    type: 'user.registered',
    occurredAt: startAt,
  }))
  const expected = (
    e: { userId: string; eventId: string },
    couponsFen: number[],
    points = 0,
    sms = 0,
  ) => ({
    userId: e.userId,
    eventId: e.eventId,
    couponsFen,
    points,
    pointEntries: points ? 1 : 0,
    sms,
  })
  const examples = {
    reward: fiveOrders(),
    welcome: simulationExample.parse({
      name: '新人转化 · 72 小时',
      initialState: base,
      events: [
        ...registration,
        {
          type: 'order.paid',
          eventId: 'P',
          orderId: 'P01',
          userId: 'U02',
          paidAmountFen: 8000,
          occurredAt: time(2),
        },
      ],
      expected: [
        expected(registration[0]!, [2000], 100),
        expected(registration[1]!, [2000], 0, 1),
      ],
    }),
    levels: simulationExample.parse({
      name: '会员分层 · LV2 至 LV5 和非会员',
      initialState: { ...base, users: [...users, nonMember] },
      events: [...manual, guestEvent],
      expected: [
        ...manual.map((e, i) => expected(e, [[1000, 5000, 5000, 10000][i]!])),
        expected(guestEvent, []),
      ],
    }),
    recall: simulationExample.parse({
      name: '沉睡召回 · 30 天边界',
      initialState: {
        ...base,
        users: users
          .slice(0, 3)
          .map((u, i) => ({ ...u, lastLogin: time(-30, i === 0 ? 0 : -1) })),
        orders: Array.from({ length: 6 }, (_, i) => ({
          userId: 'U03',
          orderId: 'S' + i,
          paidAmountFen: 1000,
          occurredAt: time(i === 5 ? -91 : -7),
        })),
      },
      events: [
        ...manual.slice(0, 3),
        { type: 'user.login', eventId: 'L', userId: 'U03', occurredAt: time(2) },
      ],
      expected: manual.slice(0, 3).map((e, i) => ({
        ...expected(e, [], 0, i === 0 ? 0 : 1),
        reason: ['无需召回', '召回成功', '未召回'][i],
      })),
    }),
    bundle: simulationExample.parse({
      name: '组合权益 · 发券、赠分和通知',
      initialState: { ...base, users: users.slice(0, 1) },
      events: [manual[0]!],
      expected: [
        {
          ...expected(manual[0]!, [2000], 100, 1),
          path: ['manual', 'coupon', 'condition', 'points', 'sms', 'end'],
        },
      ],
    }),
  }
  return simulationTemplateOrder.map((key) => examples[key])
}
