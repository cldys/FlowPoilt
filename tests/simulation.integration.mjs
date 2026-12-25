import test from 'node:test'
import assert from 'node:assert/strict'
import vector from '../fixtures/five-orders.json' with { type: 'json' }
import { withHttp } from './http-fixture.mjs'
import { fixture } from './runtime-fixture.mjs'
import c from '../packages/contracts/dist/index.js'

const path = '/simulations'
function five(workflowId) {
  return {
    workflowId,
    name: '五笔订单',
    definitionSnapshot: c.template('reward').definition,
    initialState: {
      users: vector.users,
      openingStock: vector.campaign.openingStock,
      startAt: vector.events[0].occurredAt,
    },
    events: structuredClone(vector.events),
  }
}
test('W08 两轮沙箱逐单保留同轮状态，不改变演示库存、订单、动作、任务与历史', async (t) => {
  await withHttp(t, async (ctx) => {
    const { draft, api, start } = await fixture(ctx)
    const flow = await draft()
    await api(
      '/demo/inventory',
      { workflowId: flow.id, template: '通用满减券', remaining: 1 },
      'PUT',
    )
    await start(flow, { orderId: 'O03' })
    const snapshot = async () =>
      Promise.all(
        [
          'demo_inventory',
          'demo_customers',
          'demo_orders',
          'demo_actions',
          'executions',
          'execution_outbox',
        ].map((table) => ctx.db.query('SELECT * FROM ' + table + ' ORDER BY 1,2')),
      )
    const before = await snapshot()
    assert.equal(before[5].length, 1)
    const input = five(flow.id)
    const first = await api(path, { ...input, command: { mode: 'all' } })
    const second = await api(path, {
      ...input,
      events: input.events.toReversed(),
      command: { mode: 'next' },
    })
    assert.notEqual(first.id, second.id)
    assert.equal(second.state.jobs.length, 1)
    assert.equal(second.state.inventory[0].remaining, 10)
    await api(
      '/workflows/' + flow.id + '/draft',
      { title: '新画布', brief: '', document: c.emptyDocument(), baseRevision: 1 },
      'PUT',
    )
    const last = await api(path + '/' + second.id + '/advance', {
      version: 0,
      command: { mode: 'all' },
    })
    assert.deepEqual(first.state, last.state)
    assert.deepEqual(
      last.state.jobs.map((j) => j.eventId),
      vector.events.map((e) => e.eventId),
    )
    assert.equal(last.state.inventory[0].remaining, 8)
    assert.deepEqual(
      last.state.actions.filter((a) => a.outcome === '已发放').map((a) => a.userId),
      ['U03', 'U04'],
    )
    assert.equal(last.state.jobs.at(-1).reason, '已领取')
    assert.deepEqual(await api(path + '/' + first.id), first)
    assert.deepEqual(await snapshot(), before)
  })
})
test('P07 归属、并发推进、时钟回退及非法用例隔离', async (t) => {
  await withHttp(t, async (ctx) => {
    const { api, draft, token } = await fixture(ctx)
    const other = await ctx.login('operator-d')
    const flow = await draft()
    const input = five(flow.id)
    const row = await api(path, input)
    const url = path + '/' + row.id
    const advance = url + '/advance'
    const step = { version: 0, command: { mode: 'step' } }
    assert.equal((await ctx.request(path, other, input)).status, 404)
    assert.equal((await ctx.request(path, await ctx.login('approver-b'), input)).status, 403)
    assert.equal((await ctx.request(url, other)).status, 404)
    assert.equal((await ctx.request(advance, other, step)).status, 404)
    assert.deepEqual(
      await (await ctx.request(path + '?workflowId=' + flow.id, other)).json(),
      [],
    )
    const results = await Promise.all([1, 2].map(() => ctx.request(advance, token, step)))
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409])
    const current = await api(url)
    assert.equal(current.state.steps.length, 1)
    const bad = { version: 1, command: { mode: 'until', at: '2026-12-15T00:00:00Z' } }
    assert.equal((await ctx.request(advance, token, bad)).status, 400)
    assert.deepEqual(await api(url), current)
    for (const delta of [
      { events: [input.events[0], input.events[0]] },
      { events: [{ ...input.events[0], userId: 'missing' }] },
      { definitionSnapshot: c.emptyDocument().definition },
      { definitionSnapshot: c.template('welcome').definition },
      { state: row.state },
    ])
      assert.equal((await ctx.request(path, token, { ...input, ...delta })).status, 400)
    assert.equal((await api(path + '?workflowId=' + flow.id)).length, 1)
  })
})

test('T03–T05 两张券也能定位两笔偏差，修正重跑保留旧报告与独立预期', async (t) => {
  await withHttp(t, async (ctx) => {
    const { api, draft, token } = await fixture(ctx)
    const flow = await draft()
    const [example] = await api(path + '/examples')
    const faulty = c.template('reward').definition
    faulty.nodes.find((n) => n.type === 'condition').config.when.rules[1].operator = 'gt'
    faulty.nodes.find((n) => n.type === 'coupon').config.limit = 'day'
    const input = {
      ...example,
      definitionSnapshot: faulty,
      workflowId: flow.id,
      command: { mode: 'all' },
    }
    const first = await api(path, input)
    const recipients = (r) =>
      r.assertions.flatMap((a) => a.actual.couponsFen.map(() => a.actual.userId))
    assert.deepEqual(recipients(first), vector.expected.deliberatelyFaulty.recipientIds)
    assert.equal(first.state.inventory[0].remaining, 8)
    assert.deepEqual(
      first.assertions
        .filter((a) => a.differences.length)
        .map((a) => [a.actual.orderId, a.differences[0].nodeId, a.differences[0].message]),
      [
        ['O03', 'condition', '漏发 · 检查实付金额判断'],
        ['O05', 'coupon', '多发 · 检查限领周期'],
      ],
    )
    const second = await api(path, {
      ...input,
      definitionSnapshot: c.template('reward').definition,
      command: { mode: 'step' },
    })
    assert.equal(second.assertions, null)
    const fixed = await api(path + '/' + second.id + '/advance', {
      version: 0,
      command: { mode: 'all' },
    })
    assert.deepEqual(fixed.expected, first.expected)
    assert.deepEqual(fixed.initialState, first.initialState)
    assert.deepEqual(fixed.events, first.events)
    assert.deepEqual(recipients(fixed), vector.expected.correct.recipientIds)
    assert.equal(fixed.assertions.length, 5)
    assert(fixed.assertions.every((a) => !a.differences.length))
    assert.equal(fixed.state.inventory[0].remaining, 8)
    assert.deepEqual(await api(path + '/' + first.id), first)
    assert.deepEqual(await ctx.db.query('SELECT * FROM demo_actions'), [])
    const tampered = structuredClone(example.expected)
    Object.assign(tampered[3], {
      userId: 'U02',
      orderId: 'O09',
      couponsFen: [1000],
      points: 50,
      sms: 1,
      reason: '错误',
      path: ['manual'],
    })
    const diff = await api(path, {
      ...input,
      definitionSnapshot: fixed.definitionSnapshot,
      expected: tampered,
    })
    assert.deepEqual(diff.state, fixed.state)
    assert.deepEqual(
      diff.assertions[3].differences.map((d) => d.field),
      ['userId', 'orderId', 'couponsFen', 'points', 'sms', 'path', 'reason'],
    )
    for (const expected of [tampered.slice(1), [tampered[0], ...tampered.slice(0, 4)]])
      assert.equal((await ctx.request(path, token, { ...input, expected })).status, 400)
  })
})

test('W05–W07 分层独立发券，召回等待期间只有一人重新登录，旧查询保持原值', async (t) => {
  await withHttp(t, async (ctx) => {
    const { api, draft } = await fixture(ctx)
    const [, , levels, recall] = await api(path + '/examples')
    const levelFlow = await draft(c.template('levels'))
    const run = await api(path, {
      ...levels,
      workflowId: levelFlow.id,
      definitionSnapshot: levelFlow.document.definition,
      command: { mode: 'all' },
    })
    assert.deepEqual(
      run.state.actions.map((a) => a.amountFen),
      [1000, 5000, 5000, 10000],
    )
    assert(run.assertions.every((a) => !a.differences.length))
    for (const [i, event] of levels.events.entries()) {
      const single = await api(path, {
        ...levels,
        workflowId: levelFlow.id,
        definitionSnapshot: levelFlow.document.definition,
        events: [event],
        expected: [levels.expected[i]],
        command: { mode: 'all' },
      })
      assert.equal(single.state.jobs.length, 1)
      assert.deepEqual(
        single.state.actions,
        run.state.actions.filter((a) => a.eventId === event.eventId),
      )
      assert.equal(single.assertions[0].differences.length, 0)
    }
    const guest = levels.initialState.users.find((u) => !u.isMember)
    assert.ok(guest)
    assert.deepEqual(
      run.assertions.find((a) => a.actual.userId === guest.userId).actual.couponsFen,
      [],
    )
    assert.equal(run.state.inventory[0].remaining, 6)
    const flow = await draft(c.template('recall'))
    const first = await api(path, {
      ...recall,
      workflowId: flow.id,
      definitionSnapshot: flow.document.definition,
      command: { mode: 'next' },
    })
    assert.equal(first.state.actions.length, 2)
    assert.equal(first.state.steps.filter((s) => s.type === 'user').length, 3)
    const done = await api(path + '/' + first.id + '/advance', {
      version: 0,
      command: { mode: 'all' },
    })
    assert.deepEqual(
      done.state.jobs.map((j) => j.reason),
      ['无需召回', '召回成功', '未召回'],
    )
    assert.deepEqual(
      done.state.steps.filter((s) => s.type === 'classify').map((s) => s.output.category),
      ['高频', '低频'],
    )
    const queries = done.state.steps.filter((s) => s.type === 'user' && s.eventId === 'M-U03')
    assert(queries[0].output.inactiveDays > 30)
    assert.equal(queries[1].output.inactiveDays, 5)
    assert(done.assertions.every((a) => !a.differences.length))
  })
})
