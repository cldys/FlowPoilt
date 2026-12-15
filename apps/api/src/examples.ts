import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { simulationExample, type SimulationEvent } from '@flowpilot/contracts'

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
