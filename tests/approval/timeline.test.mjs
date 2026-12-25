import test from 'node:test'
import assert from 'node:assert/strict'
import { contracts, lab } from '../copilot/fixture.mjs'

const edit = (api, path, baseRevision) =>
  api(path + '/draft', { title: '满额礼', brief: '', baseRevision }, 'operator', 'PUT')

async function snapshot(db) {
  const tables = ['workflows', 'workflow_versions', 'approvals', 'releases', 'audit_events']
  return Promise.all(
    tables.map((name) => db.query('SELECT * FROM ' + name + ' t ORDER BY to_jsonb(t)')),
  )
}

test('跨版本展示有效审批意见、发布与恢复，重复读取不改活动和审计', async (t) => {
  const { draft, api, http, db } = await lab(t)
  const path = 'workflows/' + (await draft()).id
  const first = await api(path + '/submissions', { revision: 1 })
  await api(
    'approvals/' + first.id + '/decision',
    { decision: 'REJECTED', comment: '调整门槛' },
    'reviewb',
  )
  assert.equal(
    (await http('approvals/' + first.id + '/decision', { decision: 'APPROVED' }, 'reviewc'))
      .status,
    409,
  )
  await edit(api, path, 1)
  const second = await api(path + '/submissions', { revision: 2 })
  await api(
    'approvals/' + second.id + '/decision',
    { decision: 'APPROVED', comment: ' 已核对 ' },
    'reviewc',
  )
  await api(path + '/releases', { revision: 2, approvalId: second.id })
  await edit(api, path, 2)
  await api(path + '/restore', { baseRevision: 3, revision: 2 })
  await edit(api, path, 4)
  const other = await draft()
  await api('workflows/' + other.id + '/submissions', { revision: 1 })

  const before = await snapshot(db)
  const page = await api(path + '/timeline')
  assert.deepEqual(contracts.campaignTimeline.parse(page), page)
  assert.equal(page.nextCursor, null)
  assert.deepEqual(
    page.items.map((e) => [e.action, e.actor, e.revision, e.sourceRevision, e.comment]),
    [
      ['workflow.updated', 'operator', 5, null, null],
      ['workflow.restored', 'operator', 4, 2, null],
      ['workflow.updated', 'operator', 3, null, null],
      ['workflow.published', 'operator', 2, null, null],
      ['approval.approved', 'reviewc', 2, null, '已核对'],
      ['approval.submitted', 'operator', 2, null, null],
      ['workflow.updated', 'operator', 2, null, null],
      ['approval.rejected', 'reviewb', 1, null, '调整门槛'],
      ['approval.submitted', 'operator', 1, null, null],
      ['workflow.created', 'operator', 1, null, null],
    ],
  )
  assert.deepEqual(await api(path + '/timeline'), page)
  assert.deepEqual(await snapshot(db), before)
})

test('只允许有管理权限的所有者查看，审批人仍可读取送审快照', async (t) => {
  const { api, draft, http, actors, db } = await lab(t)
  const path = 'workflows/' + (await draft()).id
  const submission = await api(path + '/submissions', { revision: 1 })
  for (const [actor, status] of [
    ['other', 404],
    ['admin', 404],
    ['reviewb', 403],
  ]) {
    assert.equal((await http(path + '/timeline', undefined, actor)).status, status)
  }
  assert.equal((await api('approvals/' + submission.id, undefined, 'reviewb')).revision, 1)
  assert.equal((await api(path + '/timeline')).items.length, 2)
  await db.query('DELETE FROM user_roles WHERE user_id=$1', [actors.operator.id])
  assert.equal((await http(path + '/timeline')).status, 403)
})

test('按 bigint 编号每页 20 条，插入新事件后继续读取仍能追溯到创建', async (t) => {
  const { api, draft, db } = await lab(t)
  await db.query('ALTER TABLE audit_events ALTER COLUMN id RESTART WITH 9007199254740992')
  const path = 'workflows/' + (await draft()).id
  for (let revision = 1; revision < 60; revision++) await edit(api, path, revision)
  const first = await api(path + '/timeline')
  await edit(api, path, 60)
  const second = await api(path + '/timeline?before=' + first.nextCursor)
  const last = await api(path + '/timeline?before=' + second.nextCursor)
  for (const page of [first, second, last]) assert.equal(page.items.length, 20)
  for (const page of [first, second]) assert.equal(page.nextCursor, page.items.at(-1).id)
  assert.equal(last.nextCursor, null)
  assert.deepEqual(
    [...first.items, ...second.items, ...last.items].map((e) => [e.id, e.revision]),
    Array.from({ length: 60 }, (_, i) => [String(9007199254741051n - BigInt(i)), 60 - i]),
  )
  assert.deepEqual(await api(path + '/timeline?before=' + last.items.at(-1).id), {
    items: [],
    nextCursor: null,
  })
})

test('无记录返回空页，非法游标返回 400，不写入操作记录', async (t) => {
  const { http, api, draft, db } = await lab(t)
  const path = 'workflows/' + (await draft()).id + '/timeline'
  await db.query('DELETE FROM audit_events')
  for (const value of ['', '0', '-1', '1.5', 'NaN', '9223372036854775808', '1&before=2']) {
    assert.equal((await http(path + '?before=' + value)).status, 400)
  }
  assert.deepEqual(await api(path), { items: [], nextCursor: null })
  assert.deepEqual(await db.query('SELECT * FROM audit_events'), [])
})

test('按实际时间翻页，同刻按编号，跨活动的游标不读取其他时间线', async (t) => {
  const { api, draft, db } = await lab(t, { clock: '2026-12-15T12:00:00Z' })
  const path = 'workflows/' + (await draft()).id
  for (let i = 1; i <= 20; i++) await edit(api, path, i)
  const [created] = await db.query(
    "SELECT id FROM audit_events WHERE action='workflow.created'",
  )
  await db.query("UPDATE lab_clock SET instant=instant-interval '2 seconds'")
  await edit(api, path, 21)
  const first = await api(path + '/timeline')
  const second = await api(path + '/timeline?before=' + first.nextCursor)
  assert.deepEqual(
    second.items.map((e) => e.id),
    [created.id, String(BigInt(created.id) + 21n)],
  )
  const other = 'workflows/' + (await draft()).id
  const foreign = (await api(other + '/timeline')).items[0]
  assert.deepEqual(await api(path + '/timeline?before=' + foreign.id), {
    items: [],
    nextCursor: null,
  })
})

test('旧审计缺少对应版本或同一时刻有多份快照时，保留事件且不猜测修订', async (t) => {
  const { api, draft, db } = await lab(t, { clock: '2026-12-15T12:00:00Z' })
  const flow = await draft()
  const path = 'workflows/' + flow.id
  await db.query("UPDATE lab_clock SET instant='2026-12-16T12:00:00Z'")
  await edit(api, path, 1)
  const a = await api(path + '/submissions', { revision: 2 })
  await api('approvals/' + a.id + '/decision', { decision: 'APPROVED' }, 'reviewb')
  await api(path + '/releases', { revision: 2, approvalId: a.id })
  await api(path + '/restore', { baseRevision: 2, revision: 2 })
  await db.query('DELETE FROM workflow_versions WHERE workflow_id=$1 AND revision=1', [flow.id])
  const { items } = await api(path + '/timeline')
  assert.deepEqual(
    items.map((e) => [e.action, e.revision, e.sourceRevision]),
    [
      ['workflow.restored', null, 2],
      ['workflow.published', 2, null],
      ['approval.approved', 2, null],
      ['approval.submitted', 2, null],
      ['workflow.updated', null, null],
      ['workflow.created', null, null],
    ],
  )
  assert.ok(items.every((e) => e.comment === null))
})

test('多条同刻审计只有一份旧快照时不借用其他操作的修订', async (t) => {
  const { api, draft, db } = await lab(t, { clock: '2026-12-15T12:00:00Z' })
  const flow = await draft()
  const path = 'workflows/' + flow.id
  await edit(api, path, 1)
  await db.query('DELETE FROM workflow_versions WHERE workflow_id=$1 AND revision=1', [flow.id])
  const { items } = await api(path + '/timeline')
  assert.deepEqual(
    items.map((e) => e.revision),
    [null, null],
  )
})

test('审批和发布跨秒完成时，时间线与审批详情和发布历史一致', async (t) => {
  const { api, draft, db } = await lab(t, { clock: '2026-12-15T12:00:00Z' })
  const path = 'workflows/' + (await draft()).id
  const a = await api(path + '/submissions', { revision: 1 })
  await db.query(`CREATE OR REPLACE FUNCTION public.clock_timestamp() RETURNS timestamptz
    LANGUAGE sql VOLATILE AS $$ SELECT instant + interval '5 seconds' FROM public.lab_clock $$`)
  await api('approvals/' + a.id + '/decision', { decision: 'APPROVED' }, 'reviewb')
  const decision = await api('approvals/' + a.id)
  await db.query("UPDATE lab_clock SET instant=instant+interval '10 seconds'")
  await api(path + '/releases', { revision: 1, approvalId: a.id })
  const [release] = await api(path + '/releases')
  const { items } = await api(path + '/timeline')
  assert.equal(items[0].createdAt, release.publishedAt)
  assert.equal(items[1].createdAt, decision.decidedAt)
  assert.equal(items[2].createdAt, decision.submittedAt)
})
