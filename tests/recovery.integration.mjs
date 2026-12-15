import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { setTimeout as pause } from 'node:timers/promises'
import c from '../packages/contracts/dist/index.js'
import database from '../packages/database/dist/index.js'
import { withHttp } from './http-fixture.mjs'
import { fixture, consumers } from './runtime-fixture.mjs'

function serial() {
  const doc = c.emptyDocument()
  for (const type of ['manual', 'coupon', 'points', 'sms', 'end']) {
    const { nodes, edges } = doc.definition
    if (nodes.length) edges.push({ source: nodes.at(-1).id, target: type, sourcePort: 'next' })
    doc.layout[type] = { x: 0, y: nodes.length * 100 }
    nodes.push(c.createNode(type))
  }
  return doc
}

test('R04、R05、R08 首次超时、落账后响应丢失、重试耗尽再恢复', async (t) => {
  await withHttp(t, async (ctx) => {
    const { db, request, login } = ctx
    const { draft, start, api, until, token } = await fixture(ctx)
    const flow = await draft(serial())
    const close = await consumers(ctx)
    try {
      const jobs = await Promise.all(
        ['points-timeout', 'coupon-response-lost', 'points-down'].map((fault, i) =>
          start(flow, { type: 'manual', userId: 'U0' + (i + 1), fault }),
        ),
      )
      const last = jobs[2].id
      await until(last, 'FAILED')
      const attempts = async (id, node) =>
        await db.query(
          'SELECT status,action_key,attempt FROM node_executions WHERE execution_id=$1 AND node_id=$2 ORDER BY version',
          [id, node],
        )
      assert.deepEqual(
        (await attempts(last, 'points')).map((n) => n.attempt),
        [1, 2, 3],
      )
      assert.equal((await attempts(last, 'sms')).length, 0)
      const path = '/executions/' + last + '/resume'
      assert.equal((await request(path, await login('operator-d'), {})).status, 404)
      await api(path, {})
      assert.equal((await request(path, token, {})).status, 409)
      for (const job of jobs) {
        await until(job.id, 'SUCCEEDED')
        const url = '/executions/' + job.id
        const history = c.executionDetail.parse(await api(url))
        assert.deepEqual(await api(url), history)
        assert.deepEqual(
          history.actions.map((a) => a.kind),
          ['coupon', 'points', 'sms'],
        )
        assert.equal(history.actions[1].amount, 100)
        for (const receipt of history.actions) {
          const request = history.steps.find((s) => s.seq === receipt.seq)
          assert.equal(request.actionKey, receipt.actionKey)
          assert.equal(
            request.status,
            job.id === jobs[1].id && receipt.kind === 'coupon' ? 'RETRYING' : 'SUCCEEDED',
          )
        }
        const ledger = await db.query(
          'SELECT kind FROM demo_actions WHERE execution_id=$1 ORDER BY kind',
          [job.id],
        )
        assert.deepEqual(
          ledger.map((r) => r.kind),
          ['coupon', 'points', 'sms'],
        )
      }
      for (const [idx, key, total] of [
        [0, 'points', 2],
        [1, 'coupon', 2],
        [2, 'points', 4],
      ]) {
        const log = await attempts(jobs[idx].id, key)
        assert.equal(log.length, total)
        assert.equal(new Set(log.map((r) => r.action_key)).size, 1)
        assert.equal(log.at(-1).status, 'SUCCEEDED')
      }
      const demo = await api('/demo')
      assert.equal(demo.inventory[0].remaining, 7)
      assert.deepEqual(
        demo.customers.slice(0, 3).map((u) => u.points),
        [100, 100, 100],
      )
    } finally {
      await close()
    }
  })
})

function launch(cfg) {
  const worker = spawn(process.execPath, ['apps/worker/dist/main.js'], {
    env: { ...process.env, ...cfg },
    stdio: 'ignore',
  })
  return async () => {
    if (worker.exitCode !== null || worker.signalCode !== null) throw Error('Worker 提前退出')
    const ended = once(worker, 'exit')
    worker.kill('SIGTERM')
    await ended
  }
}
test('R06、R07 等待 20 秒跨进程恢复并隔离原定唤醒，查单读取等待期间的新订单', async (t) => {
  await withHttp(t, async (ctx) => {
    const { cfg, db, request } = ctx
    const { draft, until, api, run, token } = await fixture(ctx)
    const doc = c.template('welcome')
    doc.definition.nodes.find((n) => n.type === 'delay').config = {
      duration: 20,
      unit: 'seconds',
    }
    const flow = await draft(doc)
    const approval = await api('/workflows/' + flow.id + '/submissions', { revision: 1 })
    const reviewer = await ctx.login('approver-b')
    assert.ok(
      (
        await request('/approvals/' + approval.id + '/decision', reviewer, {
          decision: 'APPROVED',
        })
      ).ok,
    )
    await api('/workflows/' + flow.id + '/releases', { approvalId: approval.id, revision: 1 })
    let stop = launch(cfg)
    try {
      const [empty, cancelled, paid] = await Promise.all(
        ['U01', 'U02', 'U03'].map((userId) =>
          api('/published-events', {
            workflowId: flow.id,
            type: 'user.registered',
            userId,
            eventId: 'register-' + userId,
          }),
        ),
      )
      const waiting = await Promise.all(
        [empty, cancelled, paid].map((r) => until(r.id, 'WAITING')),
      )
      assert.ok(waiting.every((job) => job.published_revision === 1))
      const path = '/executions/' + cancelled.id + '/cancel'
      await api(path, {})
      assert.equal((await request(path, token, {})).status, 409)
      assert(!(await database.advanceExecution(db, empty.id, waiting[0].version)))
      await stop()
      stop = undefined
      await api('/demo/orders', { orderId: 'P1', userId: 'U03', paidAmountFen: 1500 })
      await api(
        '/workflows/' + flow.id + '/draft',
        { title: '等待后换版', brief: '', document: c.emptyDocument(), baseRevision: 1 },
        'PUT',
      )
      const due = Math.max(...waiting.map((w) => w.available_at.getTime()))
      await pause(Math.max(0, due - Date.now() + 150))
      assert.equal((await run(empty.id)).status, 'WAITING')
      stop = launch(cfg)
      assert.equal((await until(empty.id, 'SUCCEEDED')).reason, '已发送提醒')
      assert.equal((await until(paid.id, 'SUCCEEDED')).reason, '已赠送积分')
      assert(!(await database.advanceExecution(db, cancelled.id, waiting[1].version)))
      assert.equal((await run(cancelled.id)).status, 'CANCELLED')
      const actions = await db.query(
        'SELECT user_id,kind FROM demo_actions ORDER BY user_id,kind',
      )
      assert.deepEqual(
        actions.map((a) => a.user_id + '-' + a.kind),
        ['U01-coupon', 'U01-sms', 'U02-coupon', 'U03-coupon', 'U03-points'],
      )
      const lookups = await db.query(
        "SELECT execution_id FROM node_executions WHERE node_type='orders'",
      )
      assert.deepEqual(lookups.map((r) => r.execution_id).sort(), [empty.id, paid.id].sort())
    } finally {
      await stop?.()
    }
  })
})
