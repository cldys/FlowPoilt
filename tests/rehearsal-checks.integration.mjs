import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { withHttp } from './http-fixture.mjs'
import { fixture } from './runtime-fixture.mjs'
import c from '../packages/contracts/dist/index.js'

const sets = '/rehearsals/sets',
  runs = '/rehearsals/runs'
const at = '2026-12-01T10:00:00+08:00'
const scene = (id, check = 'business', targetNodeId = 'condition') => ({
  id,
  name: id,
  purpose: '检查临界行为',
  origin: '在线 AI',
  angles: ['金额'],
  check,
  targetNodeId,
  question: '恰好达标时应发券吗？',
  sample: {
    name: id,
    initialState: {
      startAt: at,
      openingStock: 1,
      users: [
        { userId: 'A', isMember: true },
        { userId: 'B', isMember: true },
      ],
    },
    events: [
      {
        eventId: 'e1',
        type: 'order.paid',
        userId: 'A',
        orderId: 'O1',
        paidAmountFen: 10000,
        occurredAt: at,
      },
    ],
  },
})
const save = (workflowId, sourceDefinition, scenes) => ({
  workflowId,
  scenes,
  sourceDefinition,
  name: '画布场景',
  brief: '',
  requestId: randomUUID(),
})
const start = (set, definitionSnapshot = set.sourceDefinition) => ({
  workflowId: set.workflowId,
  setVersionId: set.id,
  sceneIds: set.scenes.map((s) => s.id),
  definitionSnapshot,
  requestId: randomUUID(),
})

test('新版按实际收件人、库存、业务意图与未触达目标分别计数，保留原始证据', async (t) => {
  await withHttp(t, async (ctx) => {
    const { api, draft } = await fixture(ctx)
    const d = c.template('reward').definition
    d.nodes.find((n) => n.id === 'condition').config.when.rules[1].operator = 'gt'
    const stock = scene('stock', 'stock', 'coupon')
    stock.sample.events[0].paidAmountFen = 11000
    stock.sample.events.push({
      ...stock.sample.events[0],
      eventId: 'e2',
      orderId: 'O2',
      userId: 'B',
    })
    const missed = scene('miss', 'stock', 'coupon')
    missed.sample.events[0].paidAmountFen = 9999
    const expected = scene('explicit')
    expected.sample.expected = [
      { eventId: 'e1', userId: 'A', orderId: 'O1', couponsFen: [2000], points: 0, sms: 0 },
    ]
    const set = await api(
      sets,
      save((await draft()).id, d, [scene('exact'), stock, missed, expected]),
    )
    assert.deepEqual(set.sourceDefinition, d)
    const r = await api(runs, start(set))
    assert.deepEqual(
      r.results.map((x) => x.verdict),
      ['risk', 'passed', 'unverified', 'failed'],
    )
    assert.equal(r.results[0].checks.find((x) => x.status === 'risk').field, 'couponsFen')
    assert.equal(r.results[0].state.actions.length, 0)
    assert.deepEqual(
      r.results[1].state.actions.map((a) => a.outcome),
      ['已发放', '库存不足'],
    )
    assert.deepEqual(r.summary, {
      passed: 1,
      technical: 1,
      failed: 1,
      errors: 0,
      risk: 1,
      unverified: 1,
      pending: 0,
      questions: 1,
    })
    assert.deepEqual(await api(runs + '/' + r.id), r)
    const index = ctx.db.migrations.findIndex(
      (m) => m.constructor.name === 'RehearsalEvidence1797292821000',
    )
    assert.ok(index > 0)
    for (let i = ctx.db.migrations.length - 1; i > index; i--) await ctx.db.undoLastMigration()
    await assert.rejects(ctx.db.undoLastMigration(), /已有新版预演证据/)
    await ctx.db.runMigrations()
    assert.deepEqual(
      (await api(runs + '?workflowId=' + set.workflowId)).items[0].summary,
      r.summary,
    )
  })
})

test('缺少预演存储时提示升级，迁移后恢复服务', async (t) => {
  await withHttp(t, async (ctx) => {
    const { token, api, draft } = await fixture(ctx)
    const id = (await draft()).id
    const index = ctx.db.migrations.findIndex(
      (m) => m.constructor.name === 'Rehearsals1797292820000',
    )
    assert.ok(index > 0)
    for (let i = ctx.db.migrations.length - 1; i >= index; i--) await ctx.db.undoLastMigration()
    const res = await ctx.request(sets + '?workflowId=' + id, token)
    assert.equal(res.status, 503)
    assert.match((await res.json()).message, /升级/)
    await ctx.db.runMigrations()
    assert.equal((await api(sets + '?workflowId=' + id)).total, 0)
  })
})

test('逐项确认不改原流水，复测沿用同一输入的明确预期，更正不会改写已启动的轮次', async (t) => {
  await withHttp(t, async (ctx) => {
    const { api, draft, token } = await fixture(ctx)
    const d = c.template('reward').definition
    d.nodes.find((n) => n.id === 'condition').config.when.rules[1].operator = 'gt'
    const flow = await draft()
    const set = await api(sets, save(flow.id, d, [scene('exact')]))
    const first = await api(runs, start(set))
    const path = runs + '/' + first.id + '/reviews'
    const decision = {
      sceneId: 'exact',
      eventId: 'e1',
      field: 'couponsFen',
      decision: 'reject',
      expected: [2000],
      version: first.version,
      requestId: randomUUID(),
    }
    const other = await ctx.login('operator-d')
    assert.equal((await ctx.request(path, other, decision)).status, 404)
    assert.equal((await ctx.request(path, token, { ...decision, expected: 1 })).status, 400)
    assert.equal(
      (await ctx.request(path, token, { ...decision, eventId: 'made-up' })).status,
      400,
    )
    const [a, b] = await Promise.all([api(path, decision), api(path, decision)])
    assert.deepEqual(a, b)
    assert.equal(a.summary.failed, 1)
    assert.equal(a.reviews.length, 1)
    assert.deepEqual(a.results[0].state, first.results[0].state)
    assert.equal(a.results[0].checks.find((x) => x.field).status, 'failed')
    assert.equal(
      (await ctx.request(path, token, { ...decision, requestId: randomUUID() })).status,
      409,
    )
    const read = await api(sets + '/' + set.id)
    assert.match(read.carried[0].label, /20 元券/)
    const fixed = c.template('reward').definition
    const rerun = await api(runs, start(set, fixed))
    assert.equal(rerun.summary.passed, 1)
    assert.equal(rerun.summary.technical, 0)
    assert.equal(rerun.priorFullId, first.id)
    assert.equal(rerun.results[0].comparison, 'fixed')
    const debug = await api(runs, { ...start(set, fixed), command: { mode: 'step' } })
    const changed = await api(path, {
      ...decision,
      decision: 'accept',
      expected: undefined,
      version: a.version,
      requestId: randomUUID(),
    })
    assert.equal(changed.summary.passed, 1)
    assert.equal(changed.reviews.length, 2)
    const continued = await api(runs + '/' + debug.id + '/advance', {
      version: debug.version,
      command: { mode: 'all' },
    })
    assert.equal(continued.summary.passed, 1)
    assert.equal((await api(runs, start(set, fixed))).summary.failed, 1)
    assert.deepEqual(await api(runs + '/' + rerun.id), rerun)
    const amended = scene('exact')
    amended.sample.events[0].paidAmountFen = 12000
    const newer = await api(sets, { ...save(flow.id, d, [amended]), baseId: set.id })
    assert.equal(newer.carried.length, 0)
    const updated = await api(runs, start(newer, fixed))
    assert.equal(updated.summary.risk, 1)
    assert.equal(updated.results[0].comparison, 'edited')
    await ctx.request('/workflows/' + flow.id, token, { revision: 1 }, 'DELETE')
    assert.equal((await ctx.request(path, token, decision)).status, 404)
  })
})

test('多笔触发分开确认，未填写正确答案只展示变化，不自动判已修复', async (t) => {
  await withHttp(t, async (ctx) => {
    const { api, draft } = await fixture(ctx)
    const d = c.template('reward').definition
    const sample = scene('multi')
    sample.sample.events.push({ ...sample.sample.events[0], eventId: 'e2', orderId: 'O2' })
    const set = await api(sets, save((await draft()).id, d, [sample]))
    const r = await api(runs, start(set))
    assert.equal(r.summary.questions, 2)
    const path = runs + '/' + r.id + '/reviews'
    const cast = (version, decision, eventId) =>
      api(path, {
        sceneId: 'multi',
        field: 'couponsFen',
        eventId,
        version,
        decision,
        requestId: randomUUID(),
      })
    const one = await cast(r.version, 'accept', 'e1')
    assert.equal(one.summary.risk, 1)
    const skipped = await cast(one.version, 'defer', 'e2')
    assert.equal(skipped.summary.questions, 1)
    const both = await cast(skipped.version, 'reject', 'e2')
    assert.equal(both.summary.failed, 1)
    const next = await api(runs, start(set))
    assert.equal(next.summary.questions, 1)
    assert.equal(next.summary.risk, 1)
    assert.notEqual(next.results[0].comparison, 'fixed')
  })
})

test('跨批复测和回放均固定启动时的上一整轮和判定依据', async (t) => {
  await withHttp(t, async (ctx) => {
    const { api, draft } = await fixture(ctx)
    const d = c.template('reward').definition
    const set = await api(
      sets,
      save(
        (await draft()).id,
        d,
        Array.from({ length: 6 }, (_, i) => scene('s' + i)),
      ),
    )
    const finish = (r) => api(runs + '/' + r.id + '/advance', { version: r.version })
    const a = await finish(await api(runs, start(set)))
    const cast = (r, decision) =>
      api(runs + '/' + r.id + '/reviews', {
        requestId: randomUUID(),
        sceneId: 's5',
        eventId: 'e1',
        field: 'couponsFen',
        decision,
        version: r.version,
      })
    const accepted = await cast(a, 'accept')
    const b = await api(runs, start(set))
    const current = await api(runs, start(set))
    assert.equal(current.priorFullId, a.id)
    await cast(accepted, 'defer')
    await finish(b)
    const last = await finish(current)
    assert.equal(last.results[5].comparison, 'same')
    assert.equal(last.priorFullId, a.id)
    assert.deepEqual(await api(runs + '/' + current.id), last)
  })
})

test('认可恰好满额不发券后，改图发券是新增偏差，已撤权账号不得更正', async (t) => {
  await withHttp(t, async (ctx) => {
    const { api, draft, token } = await fixture(ctx)
    const d = c.template('reward').definition
    d.nodes.find((n) => n.id === 'condition').config.when.rules[1].operator = 'gt'
    const set = await api(sets, save((await draft()).id, d, [scene('boundary')]))
    const r = await api(runs, start(set))
    const path = runs + '/' + r.id + '/reviews'
    const value = {
      requestId: randomUUID(),
      version: r.version,
      sceneId: 'boundary',
      eventId: 'e1',
      field: 'couponsFen',
      decision: 'accept',
    }
    const reviewed = await api(path, value)
    const next = await api(runs, start(set, c.template('reward').definition))
    assert.equal(next.results[0].comparison, 'newFailure')
    await ctx.db.query('DELETE FROM user_roles WHERE user_id=$1', [(await api('/me')).id])
    assert.equal(
      (
        await ctx.request(path, token, {
          ...value,
          version: reviewed.version,
          requestId: randomUUID(),
          decision: 'defer',
        })
      ).status,
      403,
    )
    assert.equal(
      (await ctx.db.query('SELECT id FROM rehearsal_reviews WHERE run_id=$1', [r.id])).length,
      1,
    )
  })
})
