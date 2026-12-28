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
