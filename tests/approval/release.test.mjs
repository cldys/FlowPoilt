import test from 'node:test'
import assert from 'node:assert/strict'
import { releaseLab, start, order } from './fixture.mjs'
import { contracts, database } from '../copilot/fixture.mjs'

test('发布会员分层活动后，高等级非会员不领券，会员仍可领取对应权益', async (t) => {
  const { draft, publish, trigger, api } = await releaseLab(t)
  const flow = await draft(contracts.template('levels'))
  await publish(flow)
  await api(
    'demo/customers',
    { userId: 'U01', name: '非会员', isMember: false, level: 5 },
    'operator',
    'PUT',
  )
  const send = (userId) => trigger(flow, { type: 'manual', eventId: 'M-' + userId, userId })
  const excluded = await send('U01')
  assert.equal(excluded.status, 'SUCCEEDED')
  assert.deepEqual(excluded.actions, [])
  const member = await send('U05')
  assert.deepEqual(
    member.actions.map((a) => [a.kind, a.amount]),
    [['coupon', 10000]],
  )
  assert.deepEqual(
    (await api('demo')).inventory.map((i) => i.remaining),
    [9],
  )
})

test('P03 · 不能借用其他申请、指定未发布版本或将批准转给新稿', async (t) => {
  const { draft, approve, api, http, update, db } = await releaseLab(t)
  const a = await draft()
  const b = await draft()
  const path = 'workflows/' + a.id + '/releases'
  const event = { workflowId: a.id, ...order('early') }
  assert.equal((await http('published-events', event)).status, 400)
  const request = await approve(a)
  const alt = await approve(b)
  assert.equal((await http(path, alt)).status, 409)
  assert.equal((await http(path, request, 'other')).status, 404)
  assert.equal((await http(path, request, 'reviewb')).status, 403)
  const results = await Promise.all([http(path, request), http(path, request)])
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409])
  const changed = contracts.template('reward')
  changed.definition.nodes.find((n) => n.id === 'coupon').config.amountFen = 3000
  await update(a, changed)
  assert.equal((await http(path, { ...request, revision: 2 })).status, 409)
  const snapshot = await api('approvals/' + request.approvalId)
  assert.equal(
    snapshot.document.definition.nodes.find((n) => n.id === 'coupon').config.amountFen,
    2000,
  )
  assert.deepEqual(
    (await api(path)).map((r) => [r.revision, r.current]),
    [[1, true]],
  )
  for (const extra of [{ revision: 2 }, { fault: 'points-down' }])
    assert.equal((await http('published-events', { ...event, ...extra })).status, 400)
  assert.equal((await http('published-events', event, 'other')).status, 404)
  assert.equal((await http('published-events', event, 'reviewb')).status, 403)
  for (const table of [
    'executions',
    'execution_outbox',
    'demo_actions',
    'demo_orders',
    'demo_inventory',
  ])
    assert.deepEqual(await db.query('SELECT * FROM ' + table), [])
})
test('P05 · 发布后注册等待时长分别为 72 和 24 小时，到期才查单', async (t) => {
  const { draft, publish, trigger, update, clock, db, api, drive } = await releaseLab(t)
  const v1 = await draft(contracts.template('welcome'))
  await publish(v1)
  const register = (userId) => ({ type: 'user.registered', eventId: 'reg-' + userId, userId })
  const a = await trigger(v1, register('U01'))
  const changed = contracts.template('welcome')
  changed.definition.nodes.find((n) => n.type === 'delay').config.duration = 24
  const v2 = await update(v1, changed)
  await publish(v2)
  const b = await trigger(v2, register('U02'))
  const hour = (n) => new Date(Date.parse(start) + 3600000 * n).toISOString()
  assert.deepEqual(
    [a, b].map((r) => [r.status, r.revision, r.availableAt, r.nodeId]),
    [
      ['WAITING', 1, hour(72), 'orders'],
      ['WAITING', 2, hour(24), 'orders'],
    ],
  )
  const step = (r) => database.advanceExecution(db, r.id, r.version)
  await clock(hour(23))
  assert.equal(await step(b), false)
  await clock(hour(24))
  assert.equal(await step(a), false)
  assert.ok(await step(b))
  assert.equal((await drive(b.id)).status, 'SUCCEEDED')
  await clock(hour(71))
  assert.equal(await step(a), false)
  assert.ok(!(await api('executions/' + a.id)).steps.some((s) => s.nodeType === 'orders'))
  await clock(hour(72))
  assert.ok(await step(a))
  assert.equal((await drive(a.id)).status, 'SUCCEEDED')
  for (const run of [a, b])
    assert.equal(
      (await api('executions/' + run.id)).steps.filter((s) => s.nodeType === 'orders').length,
      1,
    )
})
test('B08 · 换版不重置限领，重复事件保持旧版本，测试入口不能混用', async (t) => {
  const { draft, publish, update, trigger, http, db } = await releaseLab(t)
  const v1 = await draft()
  await publish(v1)
  const first = await trigger(v1, order('O1'))
  const v2 = await update(v1, v1.document, '改名')
  await publish(v2)
  const repeat = await trigger(v2, order('O1'))
  assert.deepEqual([repeat.id, repeat.revision, repeat.received], [first.id, 1, 2])
  assert.equal(
    (await http('events', { workflowId: v1.id, revision: 2, ...order('O1') })).status,
    400,
  )
  const second = await trigger(v2, order('O2'))
  assert.deepEqual([second.revision, second.actions[0].outcome], [2, '已领取'])
  assert.equal((await db.query("SELECT * FROM demo_actions WHERE outcome='已发放'")).length, 1)
  assert.equal((await db.query('SELECT remaining FROM demo_inventory'))[0].remaining, 9)
})
test('同一活动测试执行已发放的券，换版发布后仍计入限领', async (t) => {
  const { draft, api, drive, update, publish, trigger } = await releaseLab(t)
  const v1 = await draft()
  const testRun = await api('events', { workflowId: v1.id, revision: 1, ...order('test') })
  assert.equal((await drive(testRun.id)).actions[0].outcome, '已发放')
  const v2 = await update(v1, v1.document, '第二版')
  await publish(v2)
  const result = await trigger(v2, order('published'))
  assert.equal(result.actions[0].outcome, '已领取')
  assert.equal((await api('demo')).inventory[0].remaining, 9)
})
test('每日限领按订单发生时的北京时间跨日，同批处理也分别记账', async (t) => {
  const { draft, publish, trigger, api } = await releaseLab(t)
  const document = contracts.template('reward')
  document.definition.nodes.find((n) => n.type === 'coupon').config.limit = 'day'
  const flow = await draft(document)
  await publish(flow)
  const outcomes = []
  for (const [i, time] of ['15:59:59', '16:00:00', '16:00:01'].entries()) {
    const run = await trigger(flow, {
      ...order('day-' + i),
      occurredAt: '2026-12-15T' + time + 'Z',
    })
    outcomes.push(run.actions[0].outcome)
  }
  assert.deepEqual(outcomes, ['已发放', '已发放', '已领取'])
  assert.equal((await api('demo')).inventory[0].remaining, 8)
})
test('P06 · 浏览器恢复为新草稿、重新审批发布，历史券面额和记录保留', async (t) => {
  const { draft, publish, update, api, http, trigger, browser, db } = await releaseLab(t)
  const v1 = await draft()
  const path = 'workflows/' + v1.id
  await publish(v1)
  const first = await trigger(v1, order('O1'))
  const changed = contracts.template('reward')
  changed.definition.nodes.find((n) => n.type === 'coupon').config.amountFen = 3000
  const v2 = await update(v1, changed, '新版')
  await publish(v2)
  const second = await trigger(v2, order('O2', 'U04'))
  const history = await api(path + '/releases')
  assert.equal(
    (await http(path + '/releases', { approvalId: history[1].approvalId, revision: 1 })).status,
    409,
  )
  assert.equal((await http(path + '/restore', { revision: 1, baseRevision: 1 })).status, 409)
  assert.equal(
    (await http(path + '/restore', { revision: 1, baseRevision: 2 }, 'other')).status,
    404,
  )
  const page = await browser(null, 'operator', 'approvals/' + v1.id)
  page.on('dialog', (d) => d.accept())
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await page.getByText('发布历史 · 2').click()
  await click('恢复修订 1')
  await page.getByText(/已恢复为草稿修订 3/).waitFor()
  assert.deepEqual((await api(path)).document, v1.document)
  assert.equal(
    (await http(path + '/releases', { approvalId: history[1].approvalId, revision: 3 })).status,
    409,
  )
  assert.deepEqual(await api(path + '/releases'), history)
  await click('提交审批')
  await page.getByText('等待其他审批人处理。').waitFor()
  const [a] = await api('approvals')
  await api('approvals/' + a.id + '/decision', { decision: 'APPROVED' }, 'reviewc')
  await click('刷新')
  await click('发布修订 3')
  await page.getByText('当前生效 · 修订 3').waitFor()
  assert.equal((await db.query('SELECT * FROM demo_actions')).length, 2)
  const third = await trigger(v1, order('O3', 'U05'))
  for (const [i, run] of [first, second, third].entries()) {
    const r = await api('executions/' + run.id)
    assert.equal(r.revision, i + 1)
    assert.deepEqual(
      r.actions.map((a) => a.amount),
      [i === 1 ? 3000 : 2000],
    )
  }
  assert.deepEqual(
    (await api(path + '/releases')).map((r) => [r.revision, r.current]),
    [
      [3, true],
      [2, false],
      [1, false],
    ],
  )
})
