import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { withHttp } from './http-fixture.mjs'
import { fixture } from './runtime-fixture.mjs'
import c from '../packages/contracts/dist/index.js'
import { benefits, coverage } from '../apps/web/src/editor/rehearsal-evidence.ts'

const sets = '/rehearsals/sets'
const runs = '/rehearsals/runs'
const at = '2026-12-01T10:00:00+08:00'
const boundaryEvidence = (run) => coverage(run).find((item) => item.label === '金额边界')

function payment(id, paidAmountFen, couponsFen) {
  const ids = { eventId: 'E1', userId: 'A', orderId: 'O1' }
  return {
    id,
    name: id,
    purpose: '核对优惠券',
    origin: 'AI',
    expectationSource: 'ai',
    angles: ['金额边界'],
    check: 'business',
    targetNodeId: 'condition',
    sample: {
      name: id,
      initialState: {
        startAt: at,
        openingStock: 2,
        users: [{ userId: 'A', isMember: true }],
      },
      events: [{ ...ids, type: 'order.paid', paidAmountFen, occurredAt: at }],
      expected: [{ ...ids, couponsFen, points: 0, sms: 0 }],
    },
  }
}

async function setup(ctx, scenes) {
  const { api, draft } = await fixture(ctx)
  const document = c.template('reward')
  const definition = document.definition
  definition.nodes.find((n) => n.id === 'condition').config.when.rules[1].operator = 'gt'
  const { id: workflowId } = await draft(document)
  const set = await api(sets, {
    workflowId,
    sourceDefinition: definition,
    scenes,
    name: 'AI 用例',
    brief: '',
    requestId: randomUUID(),
  })
  const start = (definitionSnapshot = definition) =>
    api(runs, {
      workflowId,
      setVersionId: set.id,
      definitionSnapshot,
      sceneIds: scenes.map((s) => s.id),
      requestId: randomUUID(),
    })
  return { api, start, set }
}

test('AI 用例直接对照，缺少目标覆盖与实际偏差分开，仅临界值需要确认', async (t) => {
  await withHttp(t, async (ctx) => {
    const normal = payment('normal', 10001, [2000])
    const missed = payment('declined', 9999, [])
    missed.targetNodeId = 'coupon'
    const { start } = await setup(ctx, [
      normal,
      missed,
      payment('wrong', 10001, []),
      payment('boundary', 10000, []),
    ])
    const run = await start()
    assert.deepEqual(
      run.results.map((r) => r.verdict),
      ['passed', 'passed', 'failed', 'risk'],
    )
    assert.equal(run.summary.questions, 1)
    assert.deepEqual(run.results[2].state, run.results[0].state)
    assert.equal(run.results[2].assertions[0].differences[0].field, 'couponsFen')
    assert.equal(run.results[3].checks.find((x) => x.status === 'risk').field, 'couponsFen')
    assert.deepEqual(await ctx.db.query('SELECT * FROM demo_actions'), [])
  })
})

test('库存不足与未达门槛都没领券，也要识别实际结束分支改变', async (t) => {
  await withHttp(t, async (ctx) => {
    const scene = payment('empty', 12000, [])
    scene.sample.initialState.openingStock = 0
    scene.sample.expected[0].endNodeId = 'issued'
    const { start, set } = await setup(ctx, [scene])
    const run = await start()
    assert.equal(run.summary.passed, 1)
    const flow = structuredClone(set.sourceDefinition)
    flow.nodes.find((n) => n.id === 'condition').config.when.rules[1].value = 15000
    const retry = await start(flow)
    assert.equal(retry.summary.failed, 1)
    const diff = retry.results[0].assertions[0].differences[0]
    assert.match(diff.message, /结束分支/)
    assert.equal(diff.nodeId, 'condition')
  })
})

test('人工确认只覆盖对应事件和字段，改图后不重复提问，复测保留原始用例', async (t) => {
  await withHttp(t, async (ctx) => {
    const scene = payment('boundary', 10000, [])
    const { api, start, set } = await setup(ctx, [scene])
    const original = await start()
    assert.equal(original.summary.risk, 1)
    assert.equal(boundaryEvidence(original).status, '无法判断')
    const reviewed = await api(runs + '/' + original.id + '/reviews', {
      sceneId: scene.id,
      eventId: 'E1',
      field: 'couponsFen',
      decision: 'reject',
      expected: [2000],
      requestId: randomUUID(),
      version: original.version,
    })
    assert.equal(reviewed.summary.failed, 1)
    assert.equal(boundaryEvidence(reviewed).status, '发现偏差')
    assert.deepEqual(benefits(reviewed), ['漏发 20 元券 × 1'])
    const saved = await api(sets + '/' + set.id)
    assert.deepEqual(c.caseExpectations(saved.scenes[0], saved.carried)[0].couponsFen, [2000])
    assert.deepEqual(saved.scenes, [scene])
    const rerun = await start(c.template('reward').definition)
    assert.equal(rerun.summary.passed, 1)
    assert.equal(boundaryEvidence(rerun).status, '已验证')
    assert.deepEqual(benefits(rerun), [])
    assert.equal(rerun.summary.questions, 0)
    const result = rerun.results[0]
    assert.equal(result.comparison, 'fixed')
    assert.deepEqual(result.assertions[0].differences, [])
    assert.deepEqual(result.checks.find((x) => x.carried).wanted, [2000])
    assert.deepEqual(c.caseExpectations(scene, result.criteria)[0].couponsFen, [2000])
    assert.deepEqual(
      (await api(runs + '/' + original.id)).results[0].state,
      original.results[0].state,
    )
  })
})

test('AI 明确提出的疑点仅指向一笔触发，接受实际值后覆盖该项建议', async (t) => {
  await withHttp(t, async (ctx) => {
    const scene = payment('multiple', 11000, [2000])
    const second = { eventId: 'E2', orderId: 'O2' }
    scene.sample.events.push({ ...scene.sample.events[0], ...second })
    scene.sample.expected.push({ ...scene.sample.expected[0], ...second })
    scene.question = '第二笔订单也应当得到一张券吗？'
    scene.risk = { eventId: 'E2', field: 'couponsFen' }
    const { api, start } = await setup(ctx, [scene])
    const original = await start()
    const questions = original.results[0].checks.filter((x) => x.kind === 'question')
    assert.equal(original.results[0].verdict, 'risk')
    assert.deepEqual(benefits(original), [])
    assert.equal(boundaryEvidence(original).status, '无法判断')
    assert.deepEqual(
      questions.map((q) => q.eventId),
      ['E2'],
    )
    assert.equal(questions[0].message, scene.question)
    const reviewed = await api(runs + '/' + original.id + '/reviews', {
      sceneId: scene.id,
      ...scene.risk,
      decision: 'accept',
      requestId: randomUUID(),
      version: original.version,
    })
    assert.equal(reviewed.summary.passed, 1)
    assert.equal(boundaryEvidence(reviewed).status, '已验证')
    assert.deepEqual(benefits(reviewed), [])
    const rerun = await start()
    assert.equal(rerun.summary.passed, 1)
    assert.deepEqual(
      c.caseExpectations(scene, rerun.results[0].criteria).map((e) => e.couponsFen),
      [[2000], []],
    )
  })
})

test('确认边界不应发券同时解除关联的 AI 结束分支，原样复测不能凭空修复', async (t) => {
  await withHttp(t, async (ctx) => {
    const scene = payment('branch', 10000, [2000])
    scene.sample.expected[0].endNodeId = 'issued'
    const { api, start } = await setup(ctx, [scene])
    const first = await start()
    assert.equal(first.summary.risk, 1)
    const reviewed = await api(runs + '/' + first.id + '/reviews', {
      sceneId: scene.id,
      eventId: 'E1',
      field: 'couponsFen',
      decision: 'accept',
      requestId: randomUUID(),
      version: first.version,
    })
    assert.equal(reviewed.summary.passed, 1)
    assert.deepEqual(reviewed.results[0].assertions, first.results[0].assertions)
    assert.equal(reviewed.results[0].assertions[0].differences.length, 2)
    const rerun = await start()
    assert.equal(rerun.summary.passed, 1)
    assert.equal(rerun.results[0].comparison, 'same')
  })
})

test('确认发券疑点不覆盖同一笔短信差异，原判断流水保持可见', async (t) => {
  await withHttp(t, async (ctx) => {
    const scene = payment('separate', 10000, [2000])
    scene.sample.expected[0].sms = 1
    const { api, start, set } = await setup(ctx, [scene])
    const flow = structuredClone(set.sourceDefinition)
    const toEnd = flow.edges.find((edge) => edge.source === 'coupon')
    flow.nodes.push({ id: 'notice', type: 'sms', config: { message: '领取成功' } })
    flow.edges.push({ source: 'notice', sourcePort: 'next', target: toEnd.target })
    toEnd.target = 'notice'
    const run = await start(flow)
    assert.equal(run.summary.failed, 1)
    assert.equal(run.summary.questions, 1)
    const reviewed = await api(runs + '/' + run.id + '/reviews', {
      sceneId: scene.id,
      eventId: 'E1',
      field: 'couponsFen',
      decision: 'accept',
      requestId: randomUUID(),
      version: run.version,
    })
    assert.equal(reviewed.summary.failed, 1)
    assert.equal(reviewed.summary.questions, 0)
    assert.deepEqual(benefits(reviewed), ['漏发 短信 × 1'])
    assert.deepEqual(reviewed.results[0].assertions, run.results[0].assertions)
    assert.equal(reviewed.results[0].checks.filter((x) => x.status === 'failed').length, 1)
    const next = await start(flow)
    assert.equal(next.summary.failed, 1)
    assert.deepEqual(
      next.results[0].assertions[0].differences.map((d) => d.field),
      ['sms'],
    )
  })
})

test('披露人工改判的券面额，未确认的 AI 预期不重复计入漏发', async (t) => {
  await withHttp(t, async (ctx) => {
    const scene = payment('different', 10000, [2000])
    const { api, start } = await setup(ctx, [scene])
    const initial = await start()
    const reviewed = await api(runs + '/' + initial.id + '/reviews', {
      sceneId: scene.id,
      eventId: 'E1',
      field: 'couponsFen',
      decision: 'reject',
      expected: [3000],
      requestId: randomUUID(),
      version: initial.version,
    })
    assert.deepEqual(benefits(reviewed), ['漏发 30 元券 × 1'])
    const retry = await start()
    assert.deepEqual(benefits(retry), ['漏发 30 元券 × 1'])
    assert.equal(boundaryEvidence(retry).status, '发现偏差')
  })
})

test('同一用例的第二笔触发恰在严格边界时，仅要求核对该笔', async (t) => {
  await withHttp(t, async (ctx) => {
    const scene = payment('second', 9999, [])
    const ids = { eventId: 'E2', orderId: 'O2' }
    scene.sample.events.push({ ...scene.sample.events[0], ...ids, paidAmountFen: 10000 })
    scene.sample.expected.push({ ...scene.sample.expected[0], ...ids })
    const { start } = await setup(ctx, [scene])
    const run = await start()
    const questions = run.results[0].checks.filter((x) => x.kind === 'question')
    assert.deepEqual(
      questions.map((q) => q.eventId),
      ['E2'],
    )
    assert.equal(run.summary.risk, 1)
    assert.equal(run.summary.questions, 1)
  })
})

test('人工确认的多张券按同一断言核对，未指定动作顺序时面额排列不同也通过', async (t) => {
  await withHttp(t, async (ctx) => {
    const scene = payment('multipleCoupons', 11000, [2000])
    scene.risk = { eventId: 'E1', field: 'couponsFen' }
    scene.question = '是否应同时获得两张券？'
    const { api, start, set } = await setup(ctx, [scene])
    const initial = await start()
    await api(runs + '/' + initial.id + '/reviews', {
      sceneId: scene.id,
      ...scene.risk,
      decision: 'reject',
      expected: [1000, 2000],
      requestId: randomUUID(),
      version: initial.version,
    })
    const flow = structuredClone(set.sourceDefinition)
    const toEnd = flow.edges.find((edge) => edge.source === 'coupon')
    flow.nodes.push({
      id: 'extra',
      type: 'coupon',
      config: { template: '补充券', amountFen: 1000, limit: 'campaign' },
    })
    flow.edges.push({ source: 'extra', sourcePort: 'next', target: toEnd.target })
    toEnd.target = 'extra'
    const retry = await start(flow)
    const other = await setup(ctx, [scene])
    const first = await other.start(flow)
    await assert.rejects(
      other.api(runs + '/' + first.id + '/reviews', {
        sceneId: scene.id,
        ...scene.risk,
        decision: 'reject',
        expected: [1000, 2000],
        requestId: randomUUID(),
        version: first.version,
      }),
      /与实际一致/,
    )
    assert.deepEqual(retry.results[0].assertions[0].actual.couponsFen, [2000, 1000])
    assert.deepEqual(retry.results[0].assertions[0].differences, [])
    assert.equal(retry.summary.passed, 1)
  })
})
