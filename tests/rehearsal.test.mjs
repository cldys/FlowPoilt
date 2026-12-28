import assert from 'node:assert/strict'
import test from 'node:test'
import c from '../packages/contracts/dist/index.js'
import sim from '../packages/simulation-engine/dist/index.js'

const startAt = '2026-12-16T10:00:00+08:00'
const sample = {
  name: '新人未支付',
  initialState: { startAt, users: [{ userId: 'U', isMember: false }], openingStock: 1 },
  events: [{ eventId: 'R', type: 'user.registered', userId: 'U', occurredAt: startAt }],
  expected: [
    {
      eventId: 'R',
      userId: 'U',
      couponsFen: [2000],
      points: 0,
      sms: 1,
      actions: [{ kind: 'coupon' }, { kind: 'sms', at: '2026-12-19T02:00:00Z' }],
    },
  ],
}

test('同样发一条短信，按独立时刻核对提前和延迟，缺少时刻预期不作比较', async () => {
  for (const delay of [60, 72, 96]) {
    const definition = c.template('welcome').definition
    definition.nodes.find((n) => n.type === 'delay').config.duration = delay
    const { initialState, events, expected } = sample
    const run = sim.newSimulation(definition, { initialState, events })
    await sim.advanceSimulation(run, { mode: 'all' })
    const [result] = sim.assess(run.state, events, expected)
    if (delay === 72) assert.deepEqual(result.differences, [])
    else {
      assert.equal(result.differences[0]?.field, 'at')
      assert.match(
        result.differences[0].message,
        delay === 60 ? /提前 12 小时/ : /延迟 24 小时/,
      )
      assert.equal(result.differences[0].nodeId, 'sms')
    }
    assert.deepEqual(
      sim.assess(run.state, events, [{ ...expected[0], actions: undefined }])[0].differences,
      [],
    )
    assert.equal(sim.assess(run.state, events), null)
  }
})
test('同数量、顺序不同也能查出异常，库存不足的券不计入成功动作', async () => {
  const { initialState, events, expected } = sample
  const run = sim.newSimulation(c.template('welcome').definition, { initialState, events })
  await sim.advanceSimulation(run, { mode: 'all' })
  const result = sim.assess(run.state, events, [
    { ...expected[0], actions: [{ kind: 'sms' }, { kind: 'coupon' }] },
  ])[0]
  assert.equal(result.differences[0]?.field, 'actions')
  const noStock = sim.newSimulation(c.template('welcome').definition, {
    initialState: { ...initialState, openingStock: 0 },
    events,
  })
  await sim.advanceSimulation(noStock, { mode: 'all' })
  assert.deepEqual(
    sim.assess(noStock.state, events, [
      { ...expected[0], couponsFen: [], actions: [{ kind: 'sms' }] },
    ])[0].differences,
    [],
  )
})
test('场景记录动作时间与完整预期，拒绝同一事件的重复预期和不匹配的收件人', () => {
  assert.ok(c.rehearsalScene)
  const scene = {
    id: 'a',
    name: sample.name,
    purpose: '核对触达时间',
    angles: ['时间边界'],
    origin: '手工',
    sample,
  }
  assert.deepEqual(c.rehearsalScene.parse(scene), scene)
  for (const expected of [
    [...sample.expected, ...sample.expected],
    [{ ...sample.expected[0], userId: 'other' }],
  ]) {
    assert.equal(
      c.rehearsalScene.safeParse({ ...scene, sample: { ...sample, expected } }).success,
      false,
    )
  }
})

test('保存前拦截预期与动作总数矛盾或早于触发的时间', () => {
  const scene = {
    id: 'R',
    name: sample.name,
    purpose: '确认提醒',
    angles: [],
    origin: '手工',
    sample: structuredClone(sample),
  }
  assert.ok(c.rehearsalScene.safeParse(scene).success)
  scene.sample.expected[0].actions[1].at = '2026-12-10T02:00:00Z'
  assert.equal(c.rehearsalScene.safeParse(scene).success, false)
  scene.sample.expected[0].actions.pop()
  assert.equal(c.rehearsalScene.safeParse(scene).success, false)
})

test('积分次数至少要有对应数量的正整数积分', () => {
  for (const [points, pointEntries, count] of [
    [100, 0],
    [0, 1, 1],
    [1, undefined, 2],
  ]) {
    const scene = {
      id: 'R',
      name: sample.name,
      purpose: '次数',
      angles: [],
      origin: '手工',
      sample: structuredClone(sample),
    }
    Object.assign(scene.sample.expected[0], { points, pointEntries })
    if (count)
      for (let i = 0; i < count; i++) scene.sample.expected[0].actions.push({ kind: 'points' })
    else delete scene.sample.expected[0].actions
    assert.equal(c.rehearsalScene.safeParse(scene).success, false)
  }
})

test('同轮发券和积分错序时仍核对后续短信时刻，顺序风险仅记录一次', async () => {
  const event = { eventId: 'E', type: 'manual', userId: 'U', occurredAt: startAt }
  const run = sim.newSimulation(c.template('bundle').definition, {
    initialState: sample.initialState,
    events: [event],
  })
  await sim.advanceSimulation(run, { mode: 'all' })
  const [result] = sim.assess(
    run.state,
    [event],
    [
      {
        eventId: 'E',
        userId: 'U',
        couponsFen: [2000],
        points: 100,
        sms: 1,
        actions: [
          { kind: 'points' },
          { kind: 'coupon' },
          { kind: 'sms', at: '2026-12-16T11:00:00+08:00' },
        ],
      },
    ],
  )
  assert.deepEqual(
    result.differences.map((d) => d.field),
    ['actions', 'at'],
  )
  assert.equal(result.differences[1].message, '短信发送提前 1 小时')
})
