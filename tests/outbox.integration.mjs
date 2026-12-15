import test from 'node:test'
import assert from 'node:assert/strict'
import database from '../packages/database/dist/index.js'
import { withHttp } from './http-fixture.mjs'
import { fixture, consumers } from './runtime-fixture.mjs'

test('X04 提交后停投、租约内中断、双 Worker 补投和版本防重', async (t) => {
  await withHttp(t, async (ctx) => {
    const { db } = ctx
    const { draft, start, run, until } = await fixture(ctx)
    const flow = await draft()
    const first = await start(flow, { eventId: 'O03', orderId: 'O03' })
    assert.equal((await run(first.id)).version, 0)
    assert.deepEqual(await database.claimDeliveries(db), [{ id: first.id, version: 0 }])
    assert.deepEqual(await database.claimDeliveries(db), [])
    const burst = await Promise.all(
      Array.from({ length: 10 }, () => start(flow, { userId: 'U04' })),
    )
    const close = await consumers(ctx, 2)
    try {
      const done = await Promise.all(
        [first, ...burst].map((r) => until(r.id, 'SUCCEEDED', 15000)),
      )
      assert.equal(done.filter((r) => r.reason === '发券完成').length, 2)
      assert.equal(done.filter((r) => r.reason === '已领取').length, 9)
      assert(!(await database.advanceExecution(db, first.id, 0)))
      const [stock] = await db.query('SELECT remaining FROM demo_inventory')
      assert.equal(stock.remaining, 8)
      const [check] = await db.query(
        'SELECT count(*)::int AS n FROM execution_outbox WHERE done_at IS NULL',
      )
      assert.equal(check.n, 0)
      const [original] = await db.query(
        'SELECT attempts FROM execution_outbox WHERE execution_id=$1 AND version=0',
        [first.id],
      )
      assert.equal(original.attempts, 2)
      const [receipt] = await db.query(
        'SELECT count(*)::int AS n FROM demo_actions WHERE execution_id=$1',
        [first.id],
      )
      assert.equal(receipt.n, 1)
    } finally {
      await close()
    }
  })
})
