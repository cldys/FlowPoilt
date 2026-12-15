import test from 'node:test'
import assert from 'node:assert/strict'
import { withHttp } from './http-fixture.mjs'
import { fixture, consumers } from './runtime-fixture.mjs'
import c from '../packages/contracts/dist/index.js'

test('E02–E04 · 嵌套条件落库重开，失效引用和三种坏图均不可执行和送审', async (t) =>
  withHttp(t, async (ctx) => {
    const { draft, api, token } = await fixture(ctx)
    const nested = c.template('reward')
    const when = nested.definition.nodes[2].config.when
    when.rules[1] = {
      logic: 'or',
      rules: [
        { field: 'user.level', operator: 'gte', value: 3 },
        { field: 'user.totalFen', operator: 'gte', value: 50000 },
      ],
    }
    const reopened = await api('/workflows/' + (await draft(nested)).id)
    assert.deepEqual(reopened.document.definition.nodes[2].config.when, when)
    const lost = c.template('welcome')
    lost.definition.nodes = lost.definition.nodes.filter((n) => n.id !== 'copy')
    lost.definition.edges = lost.definition.edges.filter((e) => e.source !== 'copy')
    lost.definition.edges.find((e) => e.target === 'copy').target = 'sms'
    delete lost.layout.copy
    const loop = c.template('reward')
    loop.definition.edges.find((e) => e.target === 'issued').target = 'user'
    const orphan = c.template('reward')
    orphan.definition.nodes.push(c.createNode('end', 'orphan'))
    orphan.layout.orphan = { x: 2, y: 88 }
    const cut = c.template('reward')
    cut.definition.edges = cut.definition.edges.filter((e) => e.sourcePort !== 'no')
    for (const [i, doc] of [lost, loop, orphan, cut].entries()) {
      const flow = await draft(doc)
      const path = '/workflows/' + flow.id
      const report = await api(path + '/validate', doc)
      assert.equal(report.valid, false)
      assert.ok(report.issues.some((x) => x.nodeId))
      if (i === 0)
        assert.ok(report.issues.some((x) => x.nodeId === 'sms' && x.field === 'message'))
      const event = {
        workflowId: flow.id,
        revision: 1,
        userId: 'U03',
        eventId: 'bad' + i,
        ...(i === 0
          ? { type: 'user.registered' }
          : { type: 'order.paid', orderId: 'bad' + i, paidAmountFen: 10000 }),
      }
      assert.equal((await ctx.request('/events', token, event)).status, 400)
      assert.equal(
        (await ctx.request(path + '/submissions', token, { revision: 1 })).status,
        400,
      )
    }
    assert.deepEqual(await api('/executions'), [])
    assert.deepEqual(await api('/approvals'), [])
  }))
test('B07 R01 R02 · 两个 Worker 消费同人十单，另一已发布活动连续三次投递只发一张', async (t) =>
  withHttp(t, async (ctx) => {
    const { draft, api, until } = await fixture(ctx)
    const reviewer = await ctx.login('approver-b')
    const publish = async () => {
      const flow = await draft()
      const path = '/workflows/' + flow.id
      const submitted = await api(path + '/submissions', { revision: 1 })
      assert.ok(
        (
          await ctx.request('/approvals/' + submitted.id + '/decision', reviewer, {
            decision: 'APPROVED',
          })
        ).ok,
      )
      await api(path + '/releases', { approvalId: submitted.id, revision: 1 })
      return flow.id
    }
    const a = await publish(),
      b = await publish()
    const order = (workflowId, orderId) =>
      api('/published-events', {
        type: 'order.paid',
        workflowId,
        orderId,
        eventId: 'E-' + orderId,
        userId: 'U03',
        paidAmountFen: 10000,
      })
    const stop = await consumers(ctx, 2)
    try {
      const ten = await Promise.all(Array.from({ length: 10 }, (_, i) => order(a, 'A' + i)))
      assert.equal(new Set(ten.map((job) => job.id)).size, 10)
      const terminal = await Promise.all(ten.map((job) => until(job.id, 'SUCCEEDED')))
      assert.equal(terminal.filter((job) => job.reason === '已领取').length, 9)
      const first = await order(b, 'O03')
      await until(first.id, 'SUCCEEDED')
      for (let i = 0; i < 2; i++) {
        const duplicate = await order(b, 'O03')
        assert.equal(duplicate.id, first.id)
        assert.equal(duplicate.duplicate, true)
      }
      const receipt = await api('/executions/' + first.id)
      assert.equal(receipt.received, 3)
      assert.equal(receipt.issued, 1)
      const rows = await ctx.db.query(
        "SELECT workflow_id FROM demo_actions WHERE kind='coupon' AND outcome='已发放' AND user_id='U03'",
      )
      assert.deepEqual(rows.map((r) => r.workflow_id).sort(), [a, b].sort())
      assert.deepEqual(
        (await ctx.db.query('SELECT remaining FROM demo_inventory')).map((r) => r.remaining),
        [9, 9],
      )
    } finally {
      await stop()
    }
  }))
