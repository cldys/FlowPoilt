import type { Expectation, SimulationEvent, SimulationExample } from './simulation'
import type { WorkflowDefinition } from './workflow/schema'

type Candidate = { sample: SimulationExample; purposes: Record<string, string> }
const startAt = '2026-12-16T10:00:00+08:00'
const at = (seconds: number) => new Date(Date.parse(startAt) + seconds * 1000).toISOString()
const fen = (amount: string) => Math.round(Number(amount) * 100)

function rewardCases(threshold: number, coupon: number, daily: boolean): Candidate {
  // Keep stock available for both repeat attempts. The last two users then exercise exhaustion.
  const stock = daily ? 4 : 3
  const rows = [
    ['U01', 0, threshold + 1, false, '非会员即使满额也不领券'],
    ['U02', 60, threshold - 1, false, '差一分未达标'],
    ['U03', 120, threshold, true, '刚好满额应发券'],
    ['U04', 180, threshold + 1, true, '超过门槛一分应发券'],
    [
      'U04',
      86460,
      threshold + 1,
      daily,
      daily ? '跨日重置每日额度' : '跨日再购仍受活动限领约束',
    ],
    ['U04', 86520, threshold + 1, false, '同日重复购买不再发券'],
    ['U05', 86580, threshold + 1, true, '库存只剩最后一张仍可领取'],
    ['U06', 86640, threshold + 1, false, '库存耗尽后不再发券'],
  ] as const
  const events: SimulationEvent[] = []
  const expected: Expectation[] = []
  const purposes: Record<string, string> = {}
  rows.forEach(([userId, seconds, paidAmountFen, grant, purpose], index) => {
    const orderId = 'O0' + (index + 1)
    const eventId = 'E-' + orderId
    events.push({
      type: 'order.paid',
      eventId,
      userId,
      orderId,
      paidAmountFen,
      occurredAt: at(seconds),
    })
    expected.push({
      eventId,
      userId,
      orderId,
      couponsFen: grant ? [coupon] : [],
      points: 0,
      sms: 0,
    })
    purposes[eventId] = purpose
  })
  const users = Array.from(new Set(events.map((e) => e.userId)), (userId) => ({
    userId,
    isMember: userId !== 'U01',
  }))
  return {
    sample: {
      name: '会员满额礼 · 金额、限领与库存',
      initialState: { startAt, openingStock: stock, users },
      events,
      expected,
    },
    purposes,
  }
}

function welcomeCases(coupon: number, seconds: number, points: number): Candidate {
  const rows = [
    ['U01', [seconds - 1], true, '到期前一秒支付应得积分'],
    ['U02', [seconds], true, '支付与查单同刻，先处理支付'],
    ['U03', [seconds + 1], false, '到期后一秒支付，查单时仍需提醒'],
    ['U04', [], false, '始终未支付只发一条提醒'],
    [
      'U05',
      [Math.floor(seconds / 3), Math.floor((seconds * 2) / 3)],
      true,
      '多笔支付只奖励一次积分',
    ],
  ] as const
  const events: SimulationEvent[] = []
  const expected: Expectation[] = []
  const purposes: Record<string, string> = {}
  for (const [userId, payments, paid, purpose] of rows) {
    const eventId = 'R-' + userId
    events.push({ type: 'user.registered', eventId, userId, occurredAt: startAt })
    payments.forEach((offset, index) => {
      const orderId = userId + '-' + (index + 1)
      events.push({
        type: 'order.paid',
        userId,
        eventId: 'P-' + orderId,
        orderId,
        paidAmountFen: 5000,
        occurredAt: at(offset),
      })
    })
    expected.push({
      eventId,
      userId,
      couponsFen: [coupon],
      points: paid ? points : 0,
      pointEntries: paid ? 1 : 0,
      sms: paid ? 0 : 1,
    })
    purposes[eventId] = purpose
  }
  events.sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))
  const users = rows.map(([userId]) => ({ userId, isMember: false }))
  return {
    sample: {
      name: '注册转化 · 支付时点',
      initialState: { startAt, openingStock: 10, users },
      events,
      expected,
    },
    purposes,
  }
}

// Match the entire supported rule. Extra conditions must never be silently discarded.
const reward = new RegExp(
  [
    /^(?:会员满额礼规则|订单支付成功后(?:查询用户是否为会员)?)?/,
    /仅?会员(?:单笔)?实付(?:满|达到|≥)(\d{1,7}(?:\.\d{1,2})?)元时?/,
    /(?:可获|可领|领|发放?|赠送?|送)(?:一张|1张)?(\d{1,7}(?:\.\d{1,2})?)元(?:优惠)?券/,
    /(每人(?:整个)?活动(?:期间|期内)?|(?:整个)?活动(?:期间|期内)每人|每人每天|每天每人)/,
    /(?:只能领|限领|限)(?:一|1)次(?:不满足就结束)?$/,
  ]
    .map((part) => part.source)
    .join(''),
)

const welcome = new RegExp(
  [
    /^(?:新用户|用户|新人)?注册(?:即|后)?(?:发放?|赠送?|送)(?:一张|1张)?(\d{1,7}(?:\.\d{1,2})?)元(?:优惠)?券/,
    /(?:等待)?(\d{1,6})(小时|分钟|秒)(?:后查(?:询)?(?:新订单|注册以来的已支付订单|自注册以来是否有支付订单)|内)/,
    /(?:完成支付的用户|已支付则|有订单|有则)(?:加|赠送|奖励)(\d{1,9})积分/,
    /(?:否则|未支付的用户|无订单)(?:用AI写一条提醒并)?发送(?:一条)?(?:优惠券提醒(?:短信)?|提醒短信|模拟短信|短信)$/,
  ]
    .map((part) => part.source)
    .join(''),
)

export function generateLocalCases(
  brief: string,
  definition: WorkflowDefinition,
): Candidate | { question: string } {
  if (/\d[\s，。；,;]+\d/.test(brief)) {
    return { question: '请核对数字，中间不要使用标点或空格。' }
  }
  const rule = brief.replace(/[\s，。；,;]/g, '')
  if (definition.nodes.some((n) => n.type === 'paid')) {
    const match = reward.exec(rule)
    if (match) {
      const threshold = fen(match[1]!)
      const coupon = fen(match[2]!)
      if (threshold && coupon) return rewardCases(threshold, coupon, match[3]!.includes('每天'))
    }
    return {
      question:
        '请核对会员单笔实付门槛、券面额和每人限领周期。其他支付规则可用 AI 生成或手动编辑。',
    }
  }
  if (definition.nodes.some((n) => n.type === 'register')) {
    const match = welcome.exec(rule)
    if (match) {
      const coupon = fen(match[1]!)
      const seconds =
        Number(match[2]) * (match[3] === '小时' ? 3600 : match[3] === '分钟' ? 60 : 1)
      const points = Number(match[4])
      if (coupon && seconds && points) return welcomeCases(coupon, seconds, points)
    }
    return {
      question:
        '请核对注册赠券面额、查单时间、支付后的积分和未支付时的短信提醒。其他注册规则可用 AI 生成或手动编辑。',
    }
  }
  return {
    question:
      '本地支持订单支付触发的会员满额礼和注册触发的新人转化。其他流程可用 AI 生成或手动编辑。',
  }
}
