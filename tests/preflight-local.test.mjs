import assert from 'node:assert/strict'
import test from 'node:test'
import c from '../packages/contracts/dist/index.js'
import sim from '../packages/simulation-engine/dist/index.js'

const reward =
  '订单支付成功后，会员单笔实付满 100 元可获一张 20 元优惠券。每人整个活动期间限领一次。'
const welcome =
  '注册即发一张 20 元优惠券。72 小时后查询新订单，已支付则赠送 100 积分，否则发送一条优惠券提醒。'

function candidate(brief, definition) {
  const result = c.generateLocalCases(brief, definition)
  assert.ok(result?.sample, result?.question ?? '应能离线生成仿真场景')
  const sample = c.simulationExample.parse(result.sample)
  assert.deepEqual(
    Object.keys(result.purposes).sort(),
    sample.expected.map((e) => e.eventId).sort(),
  )
  return sample
}

async function check(definition, { initialState, events, expected }) {
  const run = sim.newSimulation(definition, { initialState, events })
  await sim.advanceSimulation(run, { mode: 'all' })
  const assertions = sim.assess(run.state, run.events, expected)
  assert.equal(assertions.length, expected.length)
  return assertions.filter((a) => a.differences.length).map((a) => a.eventId)
}

test('本地满额礼覆盖非会员、实付边界、跨日及同日限领、领完最后一张和库存耗尽', async () => {
  const graph = c.template('reward').definition
  const sample = candidate(reward, graph)
  assert.deepEqual(
    sample.events.slice(1, 4).map((e) => e.paidAmountFen),
    [9999, 10000, 10001],
  )
  assert.equal(sample.initialState.users[0].isMember, false)
  assert.equal(sample.initialState.openingStock, 3)
  assert.deepEqual(
    sample.expected.map((e) => e.couponsFen),
    [[], [], [2000], [2000], [], [], [2000], []],
  )
  assert.deepEqual(await check(graph, sample), [])

  graph.nodes.find((n) => n.type === 'condition').config.when.rules[1].operator = 'gt'
  graph.nodes.find((n) => n.type === 'coupon').config.limit = 'day'
  const same = candidate(c.rewardBrief, graph)
  assert.deepEqual(same, sample)
  assert.deepEqual(await check(graph, same), ['E-O03', 'E-O05'])
  // The cross-day case needs a successful first purchase even on the faulty threshold.
  graph.nodes.find((n) => n.type === 'coupon').config.limit = 'campaign'
  assert.ok(!(await check(graph, sample)).includes('E-O05'))
})

test('只依据满额礼原文设置分币金额及按日限领，复用真实判定引擎', async () => {
  const graph = c.template('reward').definition
  const sample = candidate('会员单笔实付满150.01元赠送30.09元券，每天每人限领一次。', graph)
  assert.deepEqual(
    sample.events.slice(1, 4).map((e) => e.paidAmountFen),
    [15000, 15001, 15002],
  )
  assert.deepEqual(
    sample.expected.map((e) => e.couponsFen),
    [[], [], [3009], [3009], [3009], [], [3009], []],
  )
  graph.nodes.find((n) => n.type === 'condition').config.when.rules[1].value = 15001
  Object.assign(graph.nodes.find((n) => n.type === 'coupon').config, {
    amountFen: 3009,
    limit: 'day',
  })
  assert.deepEqual(await check(graph, sample), [])
})

test('注册转化只对注册计分，包含到期前、同刻、后一秒、无支付和重复支付', async () => {
  const graph = c.template('welcome').definition
  const sample = candidate(welcome, graph)
  const paid = sample.events.filter((e) => e.type === 'order.paid')
  const offset = (e) =>
    (Date.parse(e.occurredAt) - Date.parse(sample.initialState.startAt)) / 1000
  assert.deepEqual(paid.filter((e) => e.userId !== 'U05').map(offset), [259199, 259200, 259201])
  assert.equal(paid.filter((e) => e.userId === 'U05').length, 2)
  assert.deepEqual(
    sample.expected.map((e) => [e.points, e.sms]),
    [
      [100, 0],
      [100, 0],
      [0, 1],
      [0, 1],
      [100, 0],
    ],
  )
  assert.deepEqual(await check(graph, sample), [])
  graph.nodes.find((n) => n.type === 'delay').config.duration = 71
  assert.deepEqual(candidate(welcome, graph), sample)
  const failed = await check(graph, sample)
  assert.equal(failed.length, 2)
})

test('从新人原文提取等待期限、奖励、面额，金额单位独立于画布', async () => {
  const graph = c.template('welcome').definition
  const sample = candidate(
    '注册即发 1 张 10 元券。等待 24 小时后查注册以来的已支付订单。有订单加 60 积分，无订单用 AI 写一条提醒并发送模拟短信。',
    graph,
  )
  assert.equal(sample.expected[0].points, 60)
  assert.deepEqual(sample.expected[0].couponsFen, [1000])
  graph.nodes.find((n) => n.type === 'delay').config.duration = 24
  graph.nodes.find((n) => n.type === 'points').config.points = 60
  graph.nodes.find((n) => n.type === 'coupon').config.amountFen = 1000
  assert.deepEqual(await check(graph, sample), [])
})

test('含糊、冲突、超限、缺少独立原文或错误触发器时不生成预期', () => {
  for (const [brief, template] of [
    ['', 'welcome'],
    [reward, 'welcome'],
    [welcome, 'reward'],
    [welcome, 'levels'],
    ['会员单笔实付满100元发一张20元券', 'reward'],
    [reward + '每天每人一次。', 'reward'],
    [reward + '还要赠送积分。', 'reward'],
    [reward.replace('满', '不满'), 'reward'],
    [reward.replace('100', '0'), 'reward'],
    [reward.replace('100', '100.005'), 'reward'],
    [reward.replace('100', '10，0'), 'reward'],
    [reward.replace('20', '9999999999'), 'reward'],
    [welcome.replace('已支付', '未支付'), 'welcome'],
    [welcome.replace('100 积分', '积分'), 'welcome'],
    [welcome.replace('72', '9999999999999999'), 'welcome'],
  ]) {
    const result = c.generateLocalCases(brief, c.template(template).definition)
    assert.ok(result?.question, brief)
    assert.ok(!result.sample)
  }
})
