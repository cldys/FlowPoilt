import test from 'node:test'
import assert from 'node:assert/strict'
import c from '../packages/contracts/dist/index.js'
import sim from '../packages/simulation-engine/dist/index.js'

const startAt = '2026-12-16T10:00:00+08:00'
const at = (seconds) => new Date(Date.parse(startAt) + seconds * 1000).toISOString()
const hour = 3600
function welcome(paidAt) {
  const events = [
    { eventId: 'join', userId: 'U01', type: 'user.registered', occurredAt: startAt },
  ]
  if (paidAt)
    events.push({
      eventId: 'paid',
      userId: 'U01',
      type: 'order.paid',
      orderId: 'O01',
      paidAmountFen: 5000,
      occurredAt: at(paidAt),
    })
  return sim.newSimulation(c.template('welcome').definition, {
    initialState: { startAt, users: [{ userId: 'U01', isMember: false }], openingStock: 10 },
    events,
  })
}
const until = (run, seconds) => sim.advanceSimulation(run, { mode: 'until', at: at(seconds) })
test('W01、W02 到期前一秒没有查单，支付与唤醒同时发生也先写订单', async () => {
  for (const paidAt of [48 * hour, 72 * hour]) {
    const run = welcome(paidAt)
    const state = await until(run, 72 * hour - 1)
    assert.deepEqual(
      state.steps.map((s) => s.type),
      ['register', 'coupon', 'delay'],
    )
    assert.equal(state.jobs[0].readyAt, Date.parse(at(72 * hour)))
    assert.equal(state.inventory[0].remaining, 9)
    assert.equal(state.users[0].points, 0)
    const before = structuredClone(state)
    await assert.rejects(until(run, 1), /不能倒退/)
    assert.deepEqual(state, before)
    await until(run, 72 * hour)
    const query = state.steps.find((s) => s.type === 'orders')
    assert.equal(query.at, state.now)
    assert.equal(query.output.count, 1)
    assert.equal(state.users[0].points, 100)
    assert.deepEqual(
      state.actions.map((a) => a.kind),
      ['coupon', 'points'],
    )
    assert(state.done)
  }
})
test('W03 始终未付或到期一秒后才付，继续推进一天只有一条预置提醒', async () => {
  for (const paidAt of [null, 72 * hour + 1]) {
    const run = welcome(paidAt)
    const state = await until(run, 72 * hour)
    assert.equal(state.steps.find((s) => s.type === 'copy').outcome, '预置文案')
    assert.equal(state.actions[1].message, '您有一张优惠券待使用。')
    await until(run, 96 * hour)
    assert.deepEqual(
      state.actions.map((a) => a.kind),
      ['coupon', 'sms'],
    )
    assert.equal(state.users[0].points, 0)
    assert.equal(state.now, Date.parse(at(96 * hour)))
  }
})
test('W04 上海次日 10 点只唤醒一次，单步可序列化续跑', async () => {
  const definition = c.emptyDocument().definition
  for (const type of ['manual', 'until', 'sms', 'end']) {
    if (definition.nodes.length)
      definition.edges.push({
        source: definition.nodes.at(-1).id,
        sourcePort: 'next',
        target: type,
      })
    definition.nodes.push(c.createNode(type))
  }
  definition.nodes[1].config.at = '2026-12-17T10:00:00+08:00'
  const run = sim.newSimulation(definition, {
    initialState: welcome().initialState,
    events: [{ type: 'manual', userId: 'U01', eventId: 'M', occurredAt: startAt }],
  })
  await sim.advanceSimulation(run, { mode: 'step' })
  assert.equal(run.state.steps.length, 1)
  await sim.advanceSimulation(run, { mode: 'next' })
  assert.equal(run.state.steps[1].wake, Date.parse(at(24 * hour)))
  assert.equal((await until(run, 24 * hour - 1)).actions.length, 0)
  const copy = JSON.parse(JSON.stringify(run))
  const state = await until(copy, 24 * hour)
  assert.deepEqual(
    state.actions.map((a) => [a.kind, a.at]),
    [['sms', Date.parse(at(24 * hour))]],
  )
  await sim.advanceSimulation(run, { mode: 'all' })
  assert.deepEqual(run.state, state)
})

test('W06 沉睡恰好 30 天不触达，多一秒才触达，最近 90 天频率由沙箱计算', async () => {
  const { simulationExamples } = await import('../apps/api/dist/examples.js')
  const { initialState, events } = simulationExamples()[3]
  initialState.orders.push({
    userId: 'U04',
    orderId: 'recent',
    paidAmountFen: 100,
    occurredAt: at(-90 * 86400),
  })
  const run = sim.newSimulation(c.template('recall').definition, { initialState, events })
  const state = await until(run, 0)
  assert.equal(state.jobs[0].reason, '无需召回')
  assert.deepEqual(
    state.actions.map((a) => a.userId),
    ['U03', 'U04'],
  )
  assert.deepEqual(
    state.steps.filter((s) => s.type === 'orders').map((s) => s.output.count),
    [5, 1],
  )
  assert.deepEqual(
    state.steps.filter((s) => s.type === 'classify').map((s) => s.output.category),
    ['高频', '一般'],
  )
  assert(state.actions.every((a) => a.kind === 'sms' && a.message.length <= 70))
})
