import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { withHttp } from './http-fixture.mjs'
import { fixture } from './runtime-fixture.mjs'
import c from '../packages/contracts/dist/index.js'

const sets = '/rehearsals/sets'
const runs = '/rehearsals/runs'
const brief = '会员实付满 100 元送 20 元券，每人活动期间限领一次'
function scene(id = 'repurchase', second = 'u1') {
  const startAt = '2026-12-16T10:00:00+08:00'
  const sample = {
    name: second === 'u1' ? '跨日复购' : '两人领取最后一张',
    initialState: {
      startAt,
      openingStock: second === 'u1' ? 10 : 1,
      users: ['u1', 'u2'].map((userId) => ({ userId, isMember: true })),
    },
    events: ['u1', second].map((userId, i) => ({
      type: 'order.paid',
      userId,
      eventId: 'e' + i,
      orderId: 'o' + i,
      paidAmountFen: 10000,
      occurredAt: i ? '2026-12-17T10:00:00+08:00' : startAt,
    })),
    expected: ['u1', second].map((userId, i) => ({
      eventId: 'e' + i,
      userId,
      orderId: 'o' + i,
      couponsFen: i ? [] : [2000],
      sms: 0,
      points: 0,
    })),
  }
  return {
    id,
    name: sample.name,
    purpose: '只发首单',
    angles: ['限领'],
    origin: '手工',
    sample,
  }
}

function save(workflowId, scenes = [scene()]) {
  return { workflowId, name: '会员活动', brief, scenes, requestId: randomUUID() }
}
function start(set, sceneIds = set.scenes.map((x) => x.id)) {
  return {
    workflowId: set.workflowId,
    setVersionId: set.id,
    sceneIds,
    definitionSnapshot: c.template('reward').definition,
    requestId: randomUUID(),
  }
}

test('保存待确认场景、重复请求、并发改名、复制及按版本翻页均不创建预演', async (t) => {
  await withHttp(t, async (ctx) => {
    const { api, draft, token } = await fixture(ctx)
    const flow = await draft()
    const initial = save(flow.id)
    const [first, retry] = await Promise.all([api(sets, initial), api(sets, initial)])
    assert.deepEqual(retry, first)
    assert.deepEqual(first.confirmed, [])
    assert.equal(first.lastRun, null)
    assert.equal(first.version, 1)
    assert.deepEqual(first.scenes, initial.scenes)
    assert.equal((await ctx.request(sets, token, { ...initial, name: '不同内容' })).status, 409)
    const rename = (name) =>
      ctx.request(sets, token, { ...save(flow.id), name, baseId: first.id })
    const updates = await Promise.all([rename('门槛核对'), rename('新版')])
    assert.deepEqual(updates.map((r) => r.status).sort(), [201, 409])
    const second = await updates.find((r) => r.ok).json()
    assert.equal(second.setId, first.setId)
    assert.equal(second.version, 2)
    assert.deepEqual(await api(sets + '/' + first.id), first)
    const copy = await api(sets, { ...save(flow.id), copyOf: first.id, name: '副本' })
    assert.notEqual(copy.setId, first.setId)
    assert.equal(copy.version, 1)
    const page = await api(sets + '?workflowId=' + flow.id + '&page=2&limit=1')
    assert.equal(page.total, 3)
    assert.deepEqual(
      page.items.map((i) => [i.id, i.count, i.origins, i.angles]),
      [[second.id, 1, ['手工'], ['限领']]],
    )
    assert.deepEqual(await api(runs + '?workflowId=' + flow.id), { items: [], total: 0 })
    assert.deepEqual(await ctx.db.query('SELECT * FROM simulation_runs'), [])
  })
})

test('完整场景隔离、局部复测、断线恢复和同时推进，保留旧版、独立预期与演示账本', async (t) => {
  await withHttp(t, async (ctx) => {
    const { api, draft, token } = await fixture(ctx)
    const flow = await draft()
    const last = scene('last', 'u2')
    const observe = scene('observe')
    delete observe.sample.expected
    const wrong = scene('wrong')
    wrong.sample.expected[0].couponsFen = [3000]
    const set = await api(
      sets,
      save(flow.id, [scene(), last, wrong, observe, scene('a'), scene('b')]),
    )
    const original = start(set)
    const [first, retry] = await Promise.all([api(runs, original), api(runs, original)])
    assert.deepEqual(first, retry)
    assert.equal(first.scope, 'full')
    assert.equal(first.done, false)
    assert.equal(first.completed, 5)
    assert.equal(first.total, 6)
    assert.deepEqual(
      first.results.map((x) => x.status),
      ['passed', 'passed', 'different', 'observed', 'passed', 'pending'],
    )
    assert.deepEqual(
      first.results[0].state.actions.map((a) => a.outcome),
      ['已发放', '已领取'],
    )
    assert.deepEqual(
      first.results[1].state.actions.map((a) => a.outcome),
      ['已发放', '库存不足'],
    )
    assert.equal(first.results[3].assertions, null)
    assert.equal(
      (await ctx.request(runs, token, { ...original, sceneIds: ['last'] })).status,
      409,
    )
    const path = runs + '/' + first.id
    const progress = await api(runs + '?workflowId=' + flow.id + '&done=false')
    assert.deepEqual(
      progress.items.map((x) => x.id),
      [first.id],
    )
    assert.deepEqual(await api(path), first)
    const v2 = await api(sets, { ...save(flow.id), baseId: set.id, name: '新版' })
    const adv = () => ctx.request(path + '/advance', token, { version: first.version })
    const steps = await Promise.all([adv(), adv()])
    assert.deepEqual(steps.map((r) => r.status).sort(), [201, 409])
    const full = await api(path)
    assert.equal(full.done, true)
    assert.equal(full.completed, 6)
    assert.equal(full.different, 1)
    assert.equal(full.observed, 1)
    assert.equal(full.failed, 0)
    assert.equal(full.set.id, set.id)
    assert.deepEqual(full.results.slice(0, 5), first.results.slice(0, 5))
    assert.deepEqual(await api(runs, original), full)
    assert.equal(
      (await ctx.request(path + '/advance', token, { version: full.version })).status,
      409,
    )
    const partial = await api(runs, start(set, ['last', 'repurchase']))
    assert.equal(partial.scope, 'partial')
    assert.equal(partial.priorFullId, full.id)
    assert.deepEqual(partial.results, [full.results[1], full.results[0]])
    assert.deepEqual(await api(path), full)
    const list = await api(runs + '?workflowId=' + flow.id + '&scope=partial&done=true')
    assert.deepEqual(
      list.items.map((x) => x.id),
      [partial.id],
    )
    assert.equal((await api(sets + '/' + set.id)).lastRun.id, partial.id)
    assert.deepEqual((await api(sets + '/' + v2.id)).confirmed, [])
    for (const table of ['demo_actions', 'executions', 'simulation_runs'])
      assert.deepEqual(await ctx.db.query('SELECT * FROM ' + table), [])
  })
})

test('错误选择、超限、错误触发或预期、冒用他人场景均不运行，撤权立即生效', async (t) => {
  await withHttp(t, async (ctx) => {
    const { api, draft, token } = await fixture(ctx)
    const flow = await draft()
    const other = await ctx.login('operator-d')
    const set = await api(sets, save(flow.id))
    const path = sets + '/' + set.id
    for (const scenes of [
      [],
      [scene(), scene()],
      Array.from({ length: 51 }, (_, i) => scene('s' + i)),
    ]) {
      assert.equal((await ctx.request(sets, token, save(flow.id, scenes))).status, 400)
    }
    for (const overrides of [
      { sceneIds: [] },
      { sceneIds: ['repurchase', 'repurchase'] },
      { sceneIds: ['missing'] },
      { scope: 'full' },
      { definitionSnapshot: c.template('welcome').definition },
      { definitionSnapshot: c.emptyDocument().definition },
    ]) {
      assert.equal(
        (await ctx.request(runs, token, { ...start(set), ...overrides })).status,
        400,
      )
    }
    for (const alter of [
      (s) => s.expected.pop(),
      (s) => (s.expected[0].userId = 'u2'),
      (s) => (s.expected[0].orderId = 'bad'),
      (s) => (s.expected[1].eventId = 'e0'),
    ]) {
      const bad = scene()
      alter(bad.sample)
      const res = await ctx.request(sets, token, save(flow.id, [bad]))
      if (res.ok)
        assert.equal((await ctx.request(runs, token, start(await res.json()))).status, 400)
      else assert.equal(res.status, 400)
    }
    assert.equal((await ctx.request(path, other)).status, 404)
    assert.equal((await ctx.request(runs, other, start(set))).status, 404)
    const next = await draft()
    assert.equal(
      (await ctx.request(sets, token, { ...save(next.id), copyOf: set.id })).status,
      404,
    )
    assert.equal(
      (await ctx.request(runs, token, { ...start(set), workflowId: next.id })).status,
      404,
    )
    assert.deepEqual(await api(runs + '?workflowId=' + flow.id), { items: [], total: 0 })
    const run = await api(runs, { ...start(set), command: { mode: 'step' } })
    const progress = runs + '/' + run.id + '/advance'
    const cmd = { version: run.version, command: { mode: 'all' } }
    assert.equal((await ctx.request(progress, other, cmd)).status, 404)
    assert.equal((await ctx.request(runs + '/' + run.id, other)).status, 404)
    assert.equal(
      (await ctx.request(sets, await ctx.login('approver-b'), save(flow.id))).status,
      403,
    )
    await ctx.db.query('DELETE FROM user_roles WHERE user_id=$1', [(await api('/me')).id])
    assert.equal((await ctx.request(progress, token, cmd)).status, 403)
    assert.equal((await ctx.request(path, token)).status, 403)
  })
})

test('调试可单步、推进、拒绝倒退、按原快照恢复，到期同刻支付先于查单', async (t) => {
  await withHttp(t, async (ctx) => {
    const { api, draft, token } = await fixture(ctx)
    const flow = await draft(c.template('welcome'))
    const [, welcome] = await api('/simulations/examples')
    welcome.events[2].occurredAt = '2026-12-19T10:00:00+08:00'
    const set = await api(sets, save(flow.id, [{ ...scene('welcome'), sample: welcome }]))
    const run = await api(runs, {
      ...start(set),
      command: { mode: 'step' },
      definitionSnapshot: flow.document.definition,
    })
    assert.equal(run.scope, 'debug')
    assert.equal(run.results[0].state.steps.length, 1)
    const path = runs + '/' + run.id
    const next = await api(path + '/advance', {
      version: run.version,
      command: { mode: 'next' },
    })
    assert.equal(next.results[0].state.actions.length, 2)
    const body = {
      version: next.version,
      command: { mode: 'until', at: '2026-12-15T00:00:00Z' },
    }
    assert.equal((await ctx.request(path + '/advance', token, body)).status, 400)
    assert.deepEqual(await api(path), next)
    const last = await api(path + '/advance', {
      version: next.version,
      command: { mode: 'all' },
    })
    assert.equal(last.results[0].status, 'passed')
    assert.deepEqual(
      last.results[0].state.actions.map((a) => a.kind),
      ['coupon', 'coupon', 'points', 'sms'],
    )
    assert.deepEqual(await api(path), last)
  })
})

test('超额批次原子拒绝，执行失败只影响当前场景，其他场景可正常判定', async (t) => {
  await withHttp(t, async (ctx) => {
    const { api, draft, token } = await fixture(ctx)
    const flow = await draft()
    const many = Array.from({ length: 11 }, (_, i) => {
      const item = scene('s' + i)
      delete item.sample.expected
      item.sample.events = Array.from({ length: 100 }, (_, j) => ({
        ...item.sample.events[0],
        eventId: 'e' + j,
        orderId: 'o' + j,
      }))
      return item
    })
    const oversized = await api(sets, save(flow.id, many))
    assert.equal((await ctx.request(runs, token, start(oversized))).status, 400)
    assert.deepEqual(await api(runs + '?workflowId=' + flow.id), { items: [], total: 0 })

    const guest = scene('guest')
    guest.sample.initialState.users[0].isMember = false
    for (const exp of guest.sample.expected) exp.couponsFen = []
    const set = await api(sets, save(flow.id, [scene(), guest]))
    const input = start(set)
    const graph = input.definitionSnapshot
    const edge = graph.edges.find((e) => e.target === 'coupon')
    edge.target = 'wait'
    graph.nodes.push({
      type: 'delay',
      id: 'wait',
      config: { duration: 999999999, unit: 'days' },
    })
    graph.edges.push({ source: 'wait', sourcePort: 'next', target: 'coupon' })
    const result = await api(runs, input)
    assert.equal(result.failed, 1)
    assert.equal(result.done, true)
    assert.deepEqual(
      result.results.map((r) => r.status),
      ['failed', 'passed'],
    )
    assert.match(result.results[0].error, /等待时间超出范围/)
    assert.deepEqual(result.results[1].state.actions, [])
    assert.deepEqual(await api(runs + '/' + result.id), result)
  })
})

test('升级保留旧轮原始数据和继续进度，新记录阻止误撤回，活动删除后不可读取和推进', async (t) => {
  await withHttp(t, async (ctx) => {
    const { api, draft, token } = await fixture(ctx)
    const { db } = ctx
    const flow = await draft()
    const [sample] = await api('/simulations/examples')
    const original = await api('/simulations', {
      ...sample,
      workflowId: flow.id,
      definitionSnapshot: flow.document.definition,
      command: { mode: 'step' },
    })
    const path = '/simulations/' + original.id
    const index = db.migrations.findIndex(
      (m) => m.constructor.name === 'Rehearsals1797292820000',
    )
    assert.ok(index >= 0)
    for (let i = db.migrations.length - 1; i >= index; i--) await db.undoLastMigration()
    const [before] = await db.query('SELECT * FROM simulation_runs WHERE id=$1', [original.id])
    await db.runMigrations()
    const [after] = await db.query('SELECT * FROM simulation_runs WHERE id=$1', [original.id])
    assert.deepEqual(after, before)
    assert.deepEqual(await api(path), original)
    assert.deepEqual(await api(sets + '?workflowId=' + flow.id), { items: [], total: 0 })
    const continued = await api(path + '/advance', {
      version: original.version,
      command: { mode: 'all' },
    })
    assert.equal(continued.state.done, true)
    assert.equal(continued.assertions.length, 5)
    assert.deepEqual(
      continued.state.actions.map((a) => a.outcome),
      ['已发放', '已发放', '已领取'],
    )
    const set = await api(sets, save(flow.id, [{ ...scene(), sample }]))
    const run = await api(runs, { ...start(set), command: { mode: 'step' } })
    const runPath = runs + '/' + run.id
    for (let i = db.migrations.length - 1; i > index; i--) await db.undoLastMigration()
    await assert.rejects(db.undoLastMigration(), /已有活动预演数据/)
    await db.runMigrations()
    assert.deepEqual(await api(runPath), run)
    const resumed = await api(runPath + '/advance', {
      version: run.version,
      command: { mode: 'all' },
    })
    assert.equal(resumed.done, true)
    assert.equal(resumed.summary, null)
    assert.equal(resumed.results[0].assertions.length, 5)
    assert.equal(
      (await ctx.request('/workflows/' + flow.id, token, { revision: 1 }, 'DELETE')).status,
      204,
    )
    assert.equal((await ctx.request(sets + '/' + set.id, token)).status, 404)
    assert.equal((await ctx.request(runPath, token)).status, 404)
    assert.equal((await ctx.request(runPath + '/advance', token, { version: 0 })).status, 404)
    assert.equal((await ctx.request(runs, token, start(set))).status, 404)
    assert.equal((await ctx.request(sets, token, save(flow.id))).status, 404)
    assert.deepEqual(await api(runs + '?workflowId=' + flow.id), { items: [], total: 0 })
    assert.deepEqual(await api(sets + '?workflowId=' + flow.id), { items: [], total: 0 })
  })
})
