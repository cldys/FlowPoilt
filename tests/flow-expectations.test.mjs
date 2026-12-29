import test from 'node:test'
import assert from 'node:assert/strict'
import c from '../packages/contracts/dist/index.js'
import engine from '../packages/simulation-engine/dist/index.js'

const startAt = '2026-12-01T08:00:00+08:00'
const users = [
  { userId: 'U1', isMember: true },
  { userId: 'U2', isMember: true },
  { userId: 'U3', isMember: false },
]
const sample = (events, openingStock = 10) => ({
  initialState: { startAt, openingStock, users },
  events,
})
const order = (i, amount, at = startAt, userId = 'U1') => ({
  eventId: 'E' + i,
  orderId: 'O' + i,
  userId,
  type: 'order.paid',
  paidAmountFen: amount,
  occurredAt: at,
})

test('会员两次达标，按活动限领跨日也只发一张，按天使用触发时北京时间，按单分别领取', () => {
  const flow = c.template('reward').definition
  const coupon = flow.nodes.find((n) => n.type === 'coupon')
  for (const [limit, sameDay, nextDay] of [
    ['campaign', [], []],
    ['day', [], [2000]],
    ['order', [2000], [2000]],
  ]) {
    coupon.config.limit = limit
    for (const [first, second, amount] of [
      ['2026-12-01T08:01:00+08:00', '2026-12-01T08:02:00+08:00', sameDay],
      ['2026-12-01T15:59:00Z', '2026-12-01T16:01:00Z', nextDay],
    ]) {
      const input = sample([order(2, 10001, second), order(1, 10000, first)])
      const before = structuredClone(input)
      const result = engine.flowExpectations(flow, input)
      assert.deepEqual(input, before)
      assert.deepEqual(result.get('E1').couponsFen, [2000])
      assert.deepEqual(result.get('E2'), {
        eventId: 'E2',
        orderId: 'O2',
        userId: 'U1',
        couponsFen: amount,
        points: 0,
        sms: 0,
        endNodeId: 'issued',
        ...(amount.length ? {} : { reason: '已领取' }),
      })
    }
  }
})

test('非会员、金额未达标均不占用首领，按用户限领，库存按同种券的成功次数扣减', () => {
  const flow = c.template('reward').definition
  const condition = flow.nodes.find((n) => n.type === 'condition')
  condition.config.when.rules[1].operator = 'gt'
  const input = sample(
    [
      order(1, 10001, startAt, 'U3'),
      order(2, 10000),
      order(3, 10001),
      order(4, 10002),
      order(5, 10001, startAt, 'U2'),
    ],
    1,
  )
  const results = engine.flowExpectations(flow, input)
  assert.deepEqual(
    [...results.values()].map((r) => [r.couponsFen, r.reason]),
    [
      [[], '未达标'],
      [[], '未达标'],
      [[2000], undefined],
      [[], '已领取'],
      [[], '库存不足'],
    ],
  )
  input.initialState.openingStock = 2
  assert.deepEqual(engine.flowExpectations(flow, input).get('E5').couponsFen, [2000])
})

test('组合权益只在成功领券后赠分并通知，切换券种不共享库存和领取次数', () => {
  const flow = c.template('bundle').definition
  const input = sample(
    ['A', 'B'].map((eventId) => ({
      eventId,
      type: 'manual',
      userId: 'U1',
      occurredAt: startAt,
    })),
    1,
  )
  const results = engine.flowExpectations(flow, input)
  assert.deepEqual(
    [...results.values()].map((r) => [r.couponsFen, r.points, r.sms, r.endNodeId]),
    [
      [[2000], 100, 1, 'end'],
      [[], 0, 0, 'skipped'],
    ],
  )
  flow.nodes.push({
    type: 'coupon',
    id: 'bonus',
    config: { template: '另一券种', limit: 'campaign', amountFen: 500 },
  })
  flow.edges.find((e) => e.source === 'sms').target = 'bonus'
  flow.edges.push({ source: 'bonus', sourcePort: 'next', target: 'end' })
  assert.deepEqual(engine.flowExpectations(flow, input).get('A').couponsFen, [2000, 500])
})

test('到期查询仅纳入同刻和更早订单，辅助事件没有独立预期', () => {
  const flow = c.template('welcome').definition
  const registration = {
    eventId: 'R',
    type: 'user.registered',
    userId: 'U1',
    occurredAt: startAt,
  }
  for (const [at, points, sms] of [
    ['2026-12-04T08:00:00+08:00', 100, 0],
    ['2026-12-04T08:00:01+08:00', 0, 1],
  ]) {
    const result = engine.flowExpectations(flow, sample([registration, order(1, 12000, at)]))
    assert.deepEqual([...result.keys()], ['R'])
    assert.equal(result.get('R').sms, sms)
    assert.equal(result.get('R').points, points)
  }
})

test('登录恰在复查时生效，等待越过有效日期时不推断后续结果', () => {
  const flow = c.template('recall').definition
  const input = sample([
    { eventId: 'A', type: 'manual', userId: 'U1', occurredAt: startAt },
    { eventId: 'L', type: 'user.login', userId: 'U1', occurredAt: '2026-12-08T08:00:00+08:00' },
  ])
  input.initialState.users = [{ ...users[0], lastLogin: '2026-11-01T07:59:59+08:00' }]
  const outcome = () => engine.flowExpectations(flow, input).get('A')
  assert.equal(outcome().endNodeId, 'back')
  input.events[1].occurredAt = '2026-12-08T08:00:01+08:00'
  assert.equal(outcome().endNodeId, 'absent')
  flow.nodes.find((n) => n.type === 'delay').config.duration = 999999999
  assert.equal(outcome(), undefined)
})

test('先触发的订单等待到次日，后触发的订单可先用完库存，限领仍按触发日判断', () => {
  const flow = c.template('reward').definition
  flow.nodes.find((n) => n.type === 'coupon').config.limit = 'day'
  flow.nodes.push({ type: 'until', id: 'wait', config: { at: '2026-12-02T12:00:00+08:00' } })
  flow.nodes.push({
    ...c.createNode('coupon', 'other'),
    config: { ...c.registry.coupon.defaults, limit: 'day' },
  })
  flow.edges.find((e) => e.target === 'coupon').target = 'wait'
  flow.edges.find((e) => e.target === 'excluded').target = 'other'
  flow.edges.push(
    { source: 'wait', sourcePort: 'next', target: 'coupon' },
    { source: 'other', sourcePort: 'next', target: 'excluded' },
  )
  const input = sample([order(1, 10000), order(2, 9999, '2026-12-02T08:00:00+08:00')], 1)
  const result = engine.flowExpectations(flow, input)
  assert.deepEqual(result.get('E2').couponsFen, [2000])
  assert.equal(result.get('E1').reason, '库存不足')
})

test('分类结果和先前不确定的库存只影响相关预期，缺失边时保守处理', () => {
  const flow = c.template('reward').definition
  flow.nodes.push(c.createNode('classify'))
  flow.edges.find((e) => e.target === 'condition').target = 'classify'
  flow.edges.push({ source: 'classify', sourcePort: 'next', target: 'condition' })
  const when = flow.nodes.find((n) => n.id === 'condition').config.when
  when.rules[1] = {
    logic: 'or',
    rules: [
      { field: 'classify.category', operator: 'eq', value: '活跃' },
      { field: 'paid.paidAmountFen', operator: 'gt', value: 10000 },
    ],
  }
  const input = sample(
    [order(1, 10000), order(2, 10001, startAt, 'U2'), order(3, 10000, startAt, 'U3')],
    1,
  )
  const result = engine.flowExpectations(flow, input)
  assert.deepEqual(result.get('E1')?.uncertain, ['couponsFen'])
  assert.deepEqual(result.get('E2')?.uncertain, ['couponsFen'])
  assert.equal(result.get('E3').uncertain, undefined)
  assert.equal(result.get('E3').reason, '未达标')

  const unconditional = structuredClone(flow)
  unconditional.nodes.push(c.createNode('points'))
  unconditional.edges.find((edge) => edge.source === 'coupon').target = 'points'
  unconditional.edges.push({ source: 'points', sourcePort: 'next', target: 'issued' })
  const reward = engine.flowExpectations(unconditional, input).get('E2')
  assert.deepEqual(reward.uncertain, ['couponsFen'])
  assert.equal(reward.points, 100)
  assert.equal(reward.endNodeId, 'issued')

  for (const openingStock of [0, 2, 10]) {
    const forecasts = engine.flowExpectations(flow, {
      ...input,
      initialState: { ...input.initialState, openingStock },
    })
    assert.equal(forecasts.get('E2').uncertain, undefined)
    assert.deepEqual(forecasts.get('E2').couponsFen, openingStock ? [2000] : [])
    if (!openingStock) {
      assert.equal(forecasts.get('E2').reason, '库存不足')
      assert.deepEqual(forecasts.get('E1').uncertain, ['reason'])
    }
  }
  const sameUser = sample([order(1, 10000), order(2, 10001)], 10)
  assert.deepEqual(engine.flowExpectations(flow, sameUser).get('E2').uncertain, ['couponsFen'])
  flow.nodes.find((n) => n.type === 'coupon').config.limit = 'order'
  assert.deepEqual(engine.flowExpectations(flow, sameUser).get('E2').couponsFen, [2000])
  input.events.shift()
  assert.deepEqual(engine.flowExpectations(flow, input).get('E2').couponsFen, [2000])
  flow.edges.pop()
  assert.equal(engine.flowExpectations(flow, input).size, 0)
})

test('固定赠分后才按分类发券，发券待确认仍保留原积分预期', () => {
  const flow = c.template('reward').definition
  const points = c.createNode('points')
  flow.nodes.push(points, c.createNode('classify'))
  flow.edges.find((e) => e.target === 'condition').target = 'points'
  flow.edges.push(
    { source: 'points', sourcePort: 'next', target: 'classify' },
    { source: 'classify', sourcePort: 'next', target: 'condition' },
  )
  const when = flow.nodes.find((n) => n.id === 'condition').config.when
  when.rules[1] = { field: 'classify.category', operator: 'eq', value: '活跃' }
  const expected = () => engine.flowExpectations(flow, sample([order(1, 10000)])).get('E1')
  const original = expected()
  assert.deepEqual(original, {
    eventId: 'E1',
    orderId: 'O1',
    userId: 'U1',
    points: 100,
    couponsFen: [],
    sms: 0,
    uncertain: ['couponsFen'],
  })
  points.config.points = 200
  assert.equal(expected().points, 200)
  assert.equal(original.points, 100)
  flow.nodes = flow.nodes.filter((n) => n.type !== 'coupon')
  flow.edges = flow.edges.filter((e) => e.source !== 'coupon')
  flow.edges.find((e) => e.target === 'coupon').target = 'issued'
  assert.deepEqual(expected().uncertain, ['reason'])
})
