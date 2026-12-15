import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { withHttp } from './http-fixture.mjs'
import { fixture, consumers } from './runtime-fixture.mjs'

test('X05 · 两个 Worker 对账 100 名独立会员的 100 笔订单', async (t) => {
  await withHttp(t, async (ctx) => {
    const { db } = ctx
    const { draft, api, start } = await fixture(ctx)
    const flow = await draft()
    await db.query(`INSERT INTO demo_customers(owner_id,user_id,name,is_member,level)
    SELECT u.id,'M'||i,'样本'||i,true,3 FROM users u CROSS JOIN generate_series(1,100) AS i WHERE u.email='operator-a@flowpilot.test'`)
    await api(
      '/demo/inventory',
      { workflowId: flow.id, template: '通用满减券', remaining: 100 },
      'PUT',
    )
    const stop = await consumers(ctx, 2)
    try {
      const begin = performance.now()
      const jobs = await Promise.all(
        Array.from({ length: 100 }, (_, i) =>
          start(flow, { userId: 'M' + (i + 1), paidAmountFen: i < 50 ? 10000 : 9999 }),
        ),
      )
      assert.equal(new Set(jobs.map((j) => j.id)).size, 100)
      let rows
      do {
        rows = await db.query(
          `SELECT user_id,status,extract(epoch from (updated_at-created_at))*1000 AS ms
        FROM executions WHERE workflow_id=$1 AND status IN ('SUCCEEDED','FAILED','CANCELLED') ORDER BY ms`,
          [flow.id],
        )
        if (rows.length === 100) break
        await sleep(25)
      } while (performance.now() - begin < 30000)
      const elapsed = Math.round(performance.now() - begin)
      assert.equal(rows.length, 100)
      const failed = rows.filter((row) => row.status !== 'SUCCEEDED').length
      assert.equal(failed, 0)
      const issued = await db.query(
        "SELECT user_id,amount FROM demo_actions WHERE workflow_id=$1 AND kind='coupon' AND outcome='已发放'",
        [flow.id],
      )
      assert.equal(issued.length, 50)
      for (const row of rows) {
        const expected = Number(row.user_id.slice(1)) <= 50
        assert.deepEqual(
          issued.filter((a) => a.user_id === row.user_id).map((a) => a.amount),
          expected ? [2000] : [],
        )
      }
      assert.equal(
        (
          await db.query('SELECT remaining FROM demo_inventory WHERE workflow_id=$1', [flow.id])
        )[0].remaining,
        50,
      )
      t.diagnostic(
        JSON.stringify({ elapsed, failed, p95ms: Number(rows[94].ms), issued: issued.length }),
      )
    } finally {
      await stop()
    }
  })
})
