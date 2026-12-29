import type { Expectation, SimulationEvent, SimulationExample } from './simulation'
import type { Condition, WorkflowDefinition } from './workflow/schema'
import type { RehearsalScene } from './rehearsal'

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

export function parseSceneRule(brief: string, definition: WorkflowDefinition) {
  if (!brief.trim()) return { question: '请填写本次活动规则，或使用历史场景。' }
  if (/\d[\s，。；,;]+\d/.test(brief)) {
    return { question: '请核对数字，中间不要使用标点或空格。' }
  }
  const rule = brief.replace(/[\s，。；,;]/g, '')
  const trigger = definition.nodes.find((n) =>
    ['paid', 'register', 'manual'].includes(n.type),
  )?.type
  const levels =
    /^非会员不发券LV(\d{1,3})及以上会员发(\d{1,7}(?:\.\d{1,2})?)元券LV(\d{1,3})至LV(\d{1,3})发(\d{1,7}(?:\.\d{1,2})?)元券其他会员发(\d{1,7}(?:\.\d{1,2})?)元券每人只发一张$/.exec(
      rule,
    )
  const recall =
    /^超过(\d{1,4})天未登录才发送模拟提醒(\d{1,4})天后重查登录状态判断是否召回成功$/.exec(rule)
  const bundle =
    /^手动发放一张(\d{1,7}(?:\.\d{1,2})?)元优惠券每人活动期间限领一次仅在发券成功后给同一用户赠送(\d{1,9})积分再发送一条模拟短信$/.exec(
      rule,
    )
  if (
    ((bundle || recall || levels) && trigger !== 'manual') ||
    (reward.test(rule) && trigger !== 'paid') ||
    (welcome.test(rule) && trigger !== 'register')
  )
    return { question: '当前画布的触发方式与规则原文不匹配，请先核对。', incompatible: true }
  if (trigger === 'paid') {
    const match = reward.exec(rule)
    if (match) {
      const threshold = fen(match[1]!)
      const coupon = fen(match[2]!)
      if (threshold && coupon)
        return { kind: 'reward' as const, threshold, coupon, daily: match[3]!.includes('每天') }
    }
    return {
      question:
        '请核对会员单笔实付门槛、券面额和每人限领周期。其他支付规则可用 AI 生成或手动编辑。',
    }
  }
  if (trigger === 'register') {
    const match = welcome.exec(rule)
    if (match) {
      const coupon = fen(match[1]!)
      const seconds =
        Number(match[2]) * (match[3] === '小时' ? 3600 : match[3] === '分钟' ? 60 : 1)
      const points = Number(match[4])
      if (coupon && seconds && points)
        return { kind: 'welcome' as const, coupon, seconds, points }
    }
    return {
      question:
        '请核对注册赠券面额、查单时间、支付后的积分和未支付时的短信提醒。其他注册规则可用 AI 生成或手动编辑。',
    }
  }
  if (levels) {
    const high = Number(levels[1]),
      low = Number(levels[3]),
      mid = Number(levels[4])
    const coupons = [fen(levels[6]!), fen(levels[5]!), fen(levels[2]!)]
    if (high === mid + 1 && low <= mid && low > 0 && high <= 100 && coupons.every((n) => n > 0))
      return { kind: 'levels' as const, high, low, mid, coupons }
  }
  if (recall && Number(recall[1]) && Number(recall[2]))
    return { kind: 'recall' as const, days: Number(recall[1]), wait: Number(recall[2]) }
  if (bundle && fen(bundle[1]!) && Number(bundle[2]))
    return { kind: 'bundle' as const, coupon: fen(bundle[1]!), points: Number(bundle[2]) }
  return {
    question: '本地规则无法确认这些条件，请核对触发方式和原文，或使用 AI 生成、复用历史场景。',
  }
}

export function generateLocalCases(
  brief: string,
  definition: WorkflowDefinition,
): Candidate | { question: string } {
  const rule = parseSceneRule(brief, definition)
  if (rule.kind === 'reward') return rewardCases(rule.threshold, rule.coupon, rule.daily)
  if (rule.kind === 'welcome') return welcomeCases(rule.coupon, rule.seconds, rule.points)
  return { question: rule.question ?? '请使用活动预演生成独立场景。' }
}

const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
export const sceneDay = (timestamp: string) => localDay.format(Date.parse(timestamp))

type Users = SimulationExample['initialState']['users']
type LocalPlan = { scenes: RehearsalScene[]; count: number }
const empty = { points: 0, pointEntries: 0, sms: 0, couponsFen: [] }
function scene(
  id: string,
  name: string,
  purpose: string,
  angles: string[],
  users: Users,
  events: SimulationEvent[],
  expected: Expectation[],
  openingStock = 10,
): RehearsalScene {
  return {
    id,
    name,
    purpose,
    origin: '本地规则',
    angles,
    sample: { name, initialState: { startAt, openingStock, users }, events, expected },
  }
}

function fields({ rules }: Condition, field: string): number[] {
  return rules.flatMap((r) =>
    'field' in r
      ? r.field.endsWith('.' + field) && typeof r.value === 'number'
        ? [r.value]
        : []
      : fields(r, field),
  )
}

function thresholds(definition: WorkflowDefinition, field: string, limit: number) {
  return new Set(
    definition.nodes
      .flatMap((n) => (n.type === 'condition' ? fields(n.config.when, field) : []))
      .filter((v) => v >= 0 && v <= limit),
  )
}

function levelBoundaries(definition: WorkflowDefinition) {
  const result = new Set<number>()
  for (const value of thresholds(definition, 'level', 100)) {
    for (const n of [value - 1, value, value + 1]) if (n >= 0 && n <= 100) result.add(n)
  }
  return result
}

function purchases(
  definition: WorkflowDefinition,
  threshold: number,
  coupon: number,
  daily: boolean,
): LocalPlan {
  const user = { userId: 'U1', isMember: true }
  const above = threshold + 1
  const amount = '满 ' + threshold / 100 + ' 元'
  const sale = (
    id: string,
    name: string,
    purpose: string,
    angles: string[],
    buyers: Users,
    amounts: number[],
    grants: boolean[],
    interval = 60,
    stock = 10,
  ) => {
    const events = amounts.map((paidAmountFen, i) => ({
      type: 'order.paid' as const,
      userId: buyers[i]?.userId ?? user.userId,
      eventId: 'E' + (i + 1),
      orderId: 'O' + (i + 1),
      paidAmountFen,
      occurredAt: at(interval * i),
    }))
    const expected = events.map(({ eventId, userId, orderId }, i) => ({
      ...empty,
      eventId,
      userId,
      orderId,
      couponsFen: grants[i] ? [coupon] : [],
    }))
    return scene(id, name, purpose, angles, buyers, events, expected, stock)
  }
  const boundary = (n: number, name: string) =>
    sale(
      'amount-' + n,
      name,
      '按原文' +
        amount +
        '核对，实付 ' +
        n / 100 +
        ' 元' +
        (n >= threshold ? '应领券' : '不领券'),
      n > threshold ? ['金额边界', '正常达标'] : ['金额边界'],
      [user],
      [n],
      [n >= threshold],
    )
  const scenes = [
    sale(
      'guest',
      '非会员满额',
      '仅会员享受奖励，非会员即使满额也不领券',
      ['参与资格'],
      [{ ...user, isMember: false }],
      [above],
      [false],
    ),
    boundary(threshold - 1, '差一分'),
    boundary(threshold, '恰好满额'),
    boundary(above, '多一分'),
    sale(
      'next-day',
      '次日复购',
      daily ? '每日限领一次，次日可再次领取' : '活动期间每人仅限一次，次日复购不再领券',
      ['重复领取'],
      [user],
      [above, above],
      [true, daily],
      86400,
    ),
    sale(
      'last-coupon',
      '只剩一张券',
      '两位合格会员先后购买，库存仅够第一人领取',
      ['库存不足'],
      [user, { userId: 'U2', isMember: true }],
      [above, above],
      [true, false],
      60,
      1,
    ),
  ]
  // Probe distinct canvas boundaries, never derive an answer from their configuration.
  const seen = new Set([threshold - 1, threshold, above])
  for (const value of thresholds(definition, 'paidAmountFen', 2147483647)) {
    for (const n of [value - 1, value, value + 1]) {
      if (seen.has(n) || n < 0 || n > 2147483647) continue
      seen.add(n)
      scenes.push(boundary(n, '画布门槛附近 · ' + n / 100 + ' 元'))
    }
  }
  for (const level of levelBoundaries(definition)) {
    scenes.push(
      sale(
        'member-' + level,
        'LV' + level + ' 会员满额',
        '原文未限制等级，LV' + level + ' 会员实付' + amount + '应发券',
        ['等级边界'],
        [{ ...user, level }],
        [above + 1],
        [true],
      ),
    )
  }
  const count = scenes.length
  scenes.push(
    sale(
      'same-day',
      '同日复购',
      '同一会员同日再次满额不重复领券',
      ['重复领取'],
      [user],
      [above, above],
      [true, false],
    ),
  )
  return { scenes, count }
}

function registrations(coupon: number, seconds: number, points: number): LocalPlan {
  const { sample, purposes } = welcomeCases(coupon, seconds, points)
  const names = ['到期前一秒支付', '到期同刻支付', '到期后一秒支付', '始终未支付', '多次支付']
  const scenes = sample.expected!.map((item, i) => {
    const user = sample.initialState.users[i]!
    const events = sample.events.filter((e) => e.userId === user.userId)
    const steps: Expectation['actions'] = [
      { kind: 'coupon', at: startAt },
      { kind: item.points ? 'points' : 'sms', at: at(seconds) },
    ]
    const angles =
      i < 3 ? ['时间边界', '动作时刻'] : [i === 3 ? '未支付提醒' : '重复支付', '动作时刻']
    return scene(
      'registration-' + i,
      names[i]!,
      purposes[item.eventId]!,
      angles,
      [user],
      events,
      [{ ...item, actions: steps }],
    )
  })
  return { scenes, count: scenes.length }
}

function manual(
  id: string,
  name: string,
  purpose: string,
  angles: string[],
  expected: Partial<Expectation>,
  user: Users[number] = { userId: 'U1', isMember: true },
  stock = 10,
  loginAt?: string,
) {
  const { userId } = user
  const events: SimulationEvent[] = [
    { type: 'manual', userId, eventId: 'E1', occurredAt: startAt },
  ]
  if (loginAt) events.push({ type: 'user.login', userId, eventId: 'L1', occurredAt: loginAt })
  return scene(
    id,
    name,
    purpose,
    angles,
    [user],
    events,
    [{ ...empty, userId, eventId: 'E1', ...expected }],
    stock,
  )
}

export function localScenePlan(
  brief: string,
  definition: WorkflowDefinition,
): LocalPlan | { question: string; incompatible?: boolean } {
  const rule = parseSceneRule(brief, definition)
  switch (rule.kind) {
    case 'reward':
      return purchases(definition, rule.threshold, rule.coupon, rule.daily)
    case 'welcome':
      return registrations(rule.coupon, rule.seconds, rule.points)
    case 'levels': {
      const { low, mid, high, coupons } = rule
      const scenes = [
        manual(
          'guest',
          '非会员不发券',
          '先核对会员身份，即使等级足够也无奖励',
          ['参与资格'],
          {},
          { userId: 'U1', level: high, isMember: false },
        ),
      ]
      const levels = new Set([low - 1, low, mid, high])
      for (const value of thresholds(definition, 'level', 100)) {
        if (levels.has(value)) continue
        for (const n of [value - 1, value, value + 1]) if (n >= 0 && n <= 100) levels.add(n)
      }
      for (const level of levels) {
        const amount = coupons[level >= high ? 2 : level >= low ? 1 : 0]!
        scenes.push(
          manual(
            'level-' + level,
            'LV' + level + ' 会员',
            '按等级互斥发放一张 ' + amount / 100 + ' 元券',
            ['等级边界', '分支互斥'],
            { couponsFen: [amount] },
            { userId: 'U1', level, isMember: true },
          ),
        )
      }
      return { scenes, count: scenes.length }
    }
    case 'recall': {
      const day = 86400
      const { days, wait } = rule
      const inactive = { userId: 'U1', isMember: true, lastLogin: at(-day * days - 1) }
      const sms: Partial<Expectation> = { sms: 1, actions: [{ kind: 'sms', at: startAt }] }
      const scenes = [
        manual(
          'recent',
          '恰好 ' + days + ' 天未登录',
          '未超过 ' + days + ' 天，不发提醒',
          ['时间边界'],
          { reason: '无需召回' },
          { ...inactive, lastLogin: at(-day * days) },
        ),
        manual(
          'back',
          '提醒后回访',
          '超过 ' + days + ' 天一秒发送提醒，' + wait + ' 天后复查应已回访',
          ['时间边界', '召回状态'],
          { ...sms, reason: '召回成功' },
          inactive,
          10,
          at(Math.min(wait, 2) * day),
        ),
        manual(
          'absent',
          '提醒后未回访',
          '超过 ' + days + ' 天一秒发送提醒，' + wait + ' 天后复查仍未回访',
          ['召回状态'],
          { ...sms, reason: '未召回' },
          inactive,
        ),
      ]
      return { scenes, count: scenes.length }
    }
    case 'bundle': {
      const { coupon, points } = rule
      const scenes = [
        manual(
          'bundle',
          '组合权益依次发放',
          '先发 ' + coupon / 100 + ' 元券，再赠送 ' + points + ' 积分并通知',
          ['正常达标', '组合权益', '动作顺序'],
          {
            couponsFen: [coupon],
            points,
            pointEntries: 1,
            sms: 1,
            actions: [{ kind: 'coupon' }, { kind: 'points' }, { kind: 'sms' }],
          },
        ),
        manual(
          'no-stock',
          '券库存不足',
          '发券被拦截后，不赠分或发送短信',
          ['库存不足', '组合权益'],
          {},
          undefined,
          0,
        ),
      ]
      return { scenes, count: scenes.length }
    }
    default:
      return { question: rule.question, incompatible: rule.incompatible }
  }
}
