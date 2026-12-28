import test from 'node:test'
import assert from 'node:assert/strict'
import { checkScene, summarize, verdict } from '../apps/api/dist/rehearsal-checks.js'
import c from '../packages/contracts/dist/index.js'
import engine from '../packages/simulation-engine/dist/index.js'

test('独立核对动作对象、按券种的收支、积分和等待时刻，绝不拿运行成功当业务确认', async () => {
  const definition = c.template('welcome').definition
  const startAt = '2026-12-01T08:00:00+08:00'
  const sample = {
    initialState: {
      startAt,
      openingStock: 1,
      users: [{ userId: 'A', isMember: true, points: 20 }],
    },
    events: [
      { type: 'user.registered', eventId: 'e', userId: 'A', occurredAt: startAt },
      {
        type: 'order.paid',
        eventId: 'p',
        userId: 'A',
        paidAmountFen: 15000,
        orderId: 'o',
        occurredAt: '2026-12-04T08:00:00+08:00',
      },
    ],
  }
  const sim = engine.newSimulation(definition, sample)
  await engine.advanceSimulation(sim, { mode: 'all' })
  const result = { state: sim.state, status: 'observed', sceneId: 't' }
  const evaluate = () => ({
    ...result,
    checks: checkScene({ sample, check: 'timing', targetNodeId: 'delay' }, definition, result),
  })
  assert.equal(verdict(evaluate()), 'passed')
  sim.state.actions[1].at--
  assert.equal(verdict(evaluate()), 'failed')
  sim.state.actions[1].at++
  assert.deepEqual(
    c
      .rehearsalBranches({ definitionSnapshot: definition, results: [result] })
      .map((b) => [b.port, b.hits]),
    [
      ['yes', 1],
      ['no', 0],
    ],
  )
  sim.state.inventory[0].remaining = -1
  sim.state.actions[0].userId = 'B'
  sim.state.users[0].points++
  sim.state.steps.find((s) => s.type === 'orders').at--
  assert.equal(verdict(evaluate()), 'failed')
  assert.equal(evaluate().checks.filter((c) => c.status === 'failed').length, 4)
  assert.equal(
    summarize([evaluate(), { ...result, status: 'pending' }, { ...result, status: 'failed' }])
      .errors,
    1,
  )
})

test('重复跨日发券与拦截后通知基于实际流水，多个问题只计一个场景', () => {
  const definition = c.template('reward').definition
  const sample = {
    initialState: { openingStock: 2, users: [{ userId: 'a' }] },
    events: [{ eventId: 'e', userId: 'a' }],
  }
  const coupon = {
    eventId: 'e',
    nodeId: 'coupon',
    kind: 'coupon',
    outcome: '已发放',
    template: '券',
    userId: 'a',
    amountFen: 2000,
  }
  const state = {
    steps: [],
    jobs: [{ eventId: 'e' }],
    actions: [
      coupon,
      { ...coupon, at: 86400000 },
      { ...coupon, outcome: '库存不足' },
      { ...coupon, kind: 'sms' },
    ],
    inventory: [{ template: '券', remaining: 0 }],
  }
  const checks = checkScene({ sample, check: 'stock' }, definition, { state })
  const summary = summarize([{ status: 'observed', checks }])
  assert.equal(summary.risk, 1)
  assert.equal(summary.questions, 2)
  assert.match(checks.find((x) => x.field === 'sms').message, /拦截/)
})

test('后续触发异常仍保留第一笔风险，整场景只算执行失败', async () => {
  const { prepare, advanceBatch } = await import('../apps/api/dist/rehearsals-engine.js')
  const d = c.template('reward').definition
  d.nodes.find((n) => n.id === 'condition').config.when.rules[1].operator = 'gt'
  d.edges.find((e) => e.target === 'coupon').target = 'wait'
  d.nodes.push({ id: 'wait', type: 'delay', config: { duration: 999999999, unit: 'days' } })
  d.edges.push({ source: 'wait', sourcePort: 'next', target: 'coupon' })
  const at = '2026-12-20T00:00:00Z'
  const set = {
    sourceDefinition: d,
    scenes: [
      {
        id: 'one',
        sample: {
          initialState: {
            startAt: at,
            users: [{ userId: 'A', isMember: true }],
            openingStock: 1,
          },
          events: [10000, 11000].map((paidAmountFen, i) => ({
            type: 'order.paid',
            userId: 'A',
            paidAmountFen,
            orderId: 'o' + i,
            eventId: 'e' + i,
            occurredAt: at,
          })),
        },
      },
    ],
  }
  const results = prepare(set, { definitionSnapshot: d, sceneIds: ['one'] })
  const { summary } = await advanceBatch(set, d, results)
  assert.equal(summary.errors, 1)
  assert.equal(summary.questions, 1)

  // A completed purchase may have a real discrepancy. The interrupted purchase
  // has no final business outcome even if an expectation was supplied.
  set.scenes[0].sample.expected = [0, 1].map((i) => ({
    eventId: 'e' + i,
    orderId: 'o' + i,
    userId: 'A',
    couponsFen: [2000],
    sms: 0,
    points: 0,
  }))
  const asserted = prepare(set, { definitionSnapshot: d, sceneIds: ['one'] })
  await advanceBatch(set, d, asserted)
  const [complete, failed] = asserted[0].assertions
  assert.match(complete.differences[0].message, /漏发/)
  assert.deepEqual(
    failed.differences.map((d) => d.field),
    ['error'],
  )
  assert.equal(failed.differences[0].nodeId, 'wait')
})
