import test from 'node:test'
import assert from 'node:assert/strict'
import { withHttp } from './http-fixture.mjs'
import { fixture } from './runtime-fixture.mjs'
import contracts from '../packages/contracts/dist/index.js'
import dbLib from '../packages/database/dist/index.js'

test('B01–B08、R01 会员、金额、重复投递、跨日与换版限领隔离', async (t) => {
  await withHttp(t, async (ctx) => {
    const { db } = ctx
    const { api, draft, start, drain } = await fixture(ctx)
    const flow = await draft()
    const send = async (userId, paidAmountFen, occurredAt) =>
      drain(await start(flow, { userId, paidAmountFen, occurredAt }))
    for (const [u, amount] of [
      ['U01', 20000],
      ['U02', 9999],
      ['U02', 6000],
      ['U02', 4000],
    ]) {
      assert.equal((await send(u, amount)).reason, '未达标')
    }
    const repeated = await Promise.all(
      [1, 2, 3].map(() => start(flow, { eventId: 'E-O03', orderId: 'O03' })),
    )
    assert.equal(new Set(repeated.map((r) => r.id)).size, 1)
    assert.equal(repeated.filter((r) => r.duplicate).length, 2)
    assert.equal((await drain(repeated[0])).reason, '发券完成')
    assert.equal((await send('U04', 10001, '2026-12-16T10:03:00+08:00')).reason, '发券完成')
    assert.equal((await send('U04', 12000, '2026-12-17T10:03:00+08:00')).reason, '已领取')
    const newer = await api(
      '/workflows/' + flow.id + '/draft',
      { title: '改名', brief: '', baseRevision: 1 },
      'PUT',
    )
    assert.equal((await drain(await start(newer))).reason, '已领取')
    assert.equal((await drain(await start(await draft()))).reason, '发券完成')
    const [stock] = await db.query(
      'SELECT remaining FROM demo_inventory WHERE workflow_id=$1',
      [flow.id],
    )
    assert.equal(stock.remaining, 8)
    assert.deepEqual(
      await db.query(
        "SELECT user_id,amount FROM demo_actions WHERE workflow_id=$1 AND outcome='已发放' ORDER BY user_id",
        [flow.id],
      ),
      [
        { user_id: 'U03', amount: 2000 },
        { user_id: 'U04', amount: 2000 },
      ],
    )
  })
})
test('组合权益只在发券成功后加分和通知，换事件号或库存耗尽不再发放', async (t) => {
  await withHttp(t, async (ctx) => {
    const { api, draft, start, drain } = await fixture(ctx)
    const flow = await draft(contracts.template('bundle'))
    await api(
      '/demo/inventory',
      { workflowId: flow.id, template: '通用满减券', remaining: 1 },
      'PUT',
    )
    const activate = async (userId) => {
      const result = await drain(await start(flow, { type: 'manual', userId }))
      assert.equal(result.status, 'SUCCEEDED')
      const { actions } = await api('/executions/' + result.id)
      return actions.map((a) => [a.kind, a.outcome])
    }
    assert.deepEqual(await activate('U03'), [
      ['coupon', '已发放'],
      ['points', '已入账'],
      ['sms', '已模拟发送'],
    ])
    assert.deepEqual(await activate('U03'), [['coupon', '已领取']])
    assert.deepEqual(await activate('U04'), [['coupon', '库存不足']])
  })
})
test('R02、R03 同人十单、重复认领及最后一张券的事务竞争', async (t) => {
  await withHttp(t, async (ctx) => {
    const { db } = ctx
    const { api, draft, start, drain } = await fixture(ctx)
    const a = await draft()
    const jobs = await Promise.all(Array.from({ length: 10 }, () => start(a)))
    const runs = await Promise.all(jobs.map(drain))
    assert.equal(runs.filter((r) => r.reason === '发券完成').length, 1)
    assert(runs.every((r) => r.status === 'SUCCEEDED'))
    const b = await draft()
    await api(
      '/demo/inventory',
      { workflowId: b.id, template: '通用满减券', remaining: 1 },
      'PUT',
    )
    const tasks = await Promise.all(['U03', 'U04'].map((userId) => start(b, { userId })))
    const results = await Promise.all(tasks.map(drain))
    assert.deepEqual(results.map((r) => r.reason).sort(), ['发券完成', '库存不足'].sort())
    assert.equal(
      (await db.query('SELECT remaining FROM demo_inventory WHERE workflow_id=$1', [b.id]))[0]
        .remaining,
      0,
    )
    const c = await draft(contracts.template('levels'))
    const manual = await start(c, { type: 'manual', userId: 'U05' })
    const claims = await Promise.all([1, 2].map(() => dbLib.advanceExecution(db, manual.id, 0)))
    assert.equal(claims.filter(Boolean).length, 1)
  })
})
test('拒绝越权、事件内容冲突、无效图及错误触发，订单与事件在同一事务中回滚', async (t) => {
  await withHttp(t, async (ctx) => {
    const { db, login, request } = ctx
    const { api, draft, start, token } = await fixture(ctx)
    const flow = await draft()
    const body = {
      type: 'order.paid',
      eventId: 'E1',
      workflowId: flow.id,
      userId: 'U03',
      orderId: 'O1',
      paidAmountFen: 10000,
      revision: 1,
    }
    assert.equal((await request('/events', await login('operator-d'), body)).status, 404)
    assert.equal((await request('/events', await login('approver-b'), body)).status, 403)
    assert.equal(
      (
        await request('/events', token, {
          ...body,
          workflowId: (await draft(contracts.emptyDocument())).id,
        })
      ).status,
      400,
    )
    assert.equal(
      (
        await request('/executions', token, {
          type: 'manual',
          workflowId: flow.id,
          revision: 1,
          userId: 'U03',
          eventId: 'E2',
        })
      ).status,
      400,
    )
    await start(flow, body)
    for (const eventId of ['E1', 'E2'])
      assert.equal(
        (await request('/events', token, { ...body, paidAmountFen: 9, eventId })).status,
        400,
      )
    assert.equal((await db.query('SELECT * FROM executions')).length, 1)
    assert.equal((await db.query('SELECT * FROM demo_orders')).length, 1)
    await api(
      '/demo/customers',
      { userId: 'trial', name: '模拟访客', level: 2, isMember: true },
      'PUT',
    )
    assert((await api('/demo')).customers.some((u) => u.userId === 'trial'))
  })
})
