import assert from 'node:assert/strict'
import test from 'node:test'
import { lab } from '../copilot/fixture.mjs'
import { releaseLab, order } from './fixture.mjs'

test('审批或发布审计落库失败时，决定、历史和指针都回滚', async (t) => {
  const { db, api, http, draft } = await lab(t)
  const a = await draft()
  const path = 'workflows/' + a.id
  const req = await api(path + '/submissions', { revision: 1 })
  const decide = 'approvals/' + req.id + '/decision'
  await db.query(
    `ALTER TABLE audit_events ADD CONSTRAINT simulate_error CHECK (action NOT IN ('approval.approved','workflow.published'))`,
  )
  assert.equal((await http(decide, { decision: 'APPROVED' }, 'reviewb')).status, 500)
  assert.equal((await api('approvals/' + req.id)).status, 'PENDING')
  await db.query('ALTER TABLE audit_events DROP CONSTRAINT simulate_error')
  await api(decide, { decision: 'APPROVED' }, 'reviewb')
  await db.query(
    `ALTER TABLE audit_events ADD CONSTRAINT simulate_error CHECK (action<>'workflow.published')`,
  )
  assert.equal(
    (await http(path + '/releases', { revision: 1, approvalId: req.id })).status,
    500,
  )
  assert.deepEqual(await api(path + '/releases'), [])
  assert.equal((await api('workflows'))[0].publishedRevision, null)
})
test('在旧版测试执行之上升级，往返迁移后旧记录仍为测试来源', async (t) => {
  const { db, draft, api, drive } = await releaseLab(t)
  const flow = await draft()
  const run = await drive(
    (await api('events', { ...order('old'), workflowId: flow.id, revision: 1 })).id,
  )
  assert.equal(run.source, 'test')
  const start = db.migrations.findIndex((m) => m.constructor.name === 'Approvals1797292810000')
  assert.ok(start >= 0)
  const count = db.migrations.length - start
  assert.ok(count >= 2)
  for (let i = 0; i < count; i++) await db.undoLastMigration()
  assert.deepEqual(
    await db.query("SELECT to_regclass('releases') AS r,to_regclass('approvals') AS a"),
    [{ r: null, a: null }],
  )
  assert.equal(
    (await db.query('SELECT revision FROM executions WHERE id=$1', [run.id]))[0].revision,
    1,
  )
  assert.equal((await db.runMigrations()).length, count)
  assert.equal((await db.runMigrations()).length, 0)
  assert.deepEqual(await api('executions/' + run.id), run)
  assert.deepEqual(await api('workflows/' + flow.id + '/releases'), [])
  assert.deepEqual(await api('executions?source=published'), [])
})
