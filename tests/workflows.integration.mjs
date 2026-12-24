import test from 'node:test'
import assert from 'node:assert/strict'
import contracts from '../packages/contracts/dist/index.js'
import { withHttp } from './http-fixture.mjs'

test('活动列表按最新修订展示状态，保留生效版本，不继承旧版审批', async (t) => {
  await withHttp(t, async ({ request, login }) => {
    const owner = await login('operator-a')
    const reviewer = await login('approver-b')
    const other = await login('operator-d')
    async function send(path, body, token = owner, method) {
      const res = await request(path, token, body, method)
      assert.ok(res.ok, path + ' ' + res.status)
      return res.json()
    }
    const rule = { title: '会员满额礼', brief: '', document: contracts.template('reward') }
    const { id } = await send('/workflows', rule)
    const path = '/workflows/' + id
    const list = '/workflows?includeStatus=1'
    async function check(revision, status, published = null) {
      const items = contracts.campaignSummary.array().parse(await send(list))
      assert.deepEqual(
        items.map((d) => [d.id, d.revision, d.revisionStatus, d.publishedRevision]),
        [[id, revision, status, published]],
      )
      assert.deepEqual(await send(list, undefined, other), [])
      const legacy = contracts.draftSchema.array().parse(await send('/workflows'))
      assert.deepEqual(
        legacy.map((d) => ({ ...d, revisionStatus: status })),
        items,
      )
    }
    await check(1, 'DRAFT')
    const first = await send(path + '/submissions', { revision: 1 })
    await check(1, 'PENDING')
    await send('/approvals/' + first.id + '/decision', { decision: 'APPROVED' }, reviewer)
    await check(1, 'APPROVED')
    await send(path + '/releases', { revision: 1, approvalId: first.id })
    await check(1, 'PUBLISHED', 1)

    await send(path + '/draft', { ...rule, title: '第二版', baseRevision: 1 }, owner, 'PUT')
    await check(2, 'DRAFT', 1)
    const next = await send(path + '/submissions', { revision: 2 })
    await check(2, 'PENDING', 1)
    await send(
      '/approvals/' + next.id + '/decision',
      { decision: 'REJECTED', comment: '请补充活动说明' },
      reviewer,
    )
    await check(2, 'REJECTED', 1)
    await send(path + '/draft', { ...rule, baseRevision: 2 }, owner, 'PUT')
    await check(3, 'DRAFT', 1)
  })
})

test('私有草稿、并发修改、审计原子性及撤销角色', async (t) => {
  await withHttp(t, async ({ db, request, login }) => {
    const a = await login('operator-a'),
      d = await login('operator-d')
    const body = { title: '会员满额礼', brief: '单笔消费满 100 元' }
    assert.equal((await request('/workflows', a, { ...body, ownerId: 'another' })).status, 400)
    assert.equal((await request('/workflows', a, { ...body, title: '  ' })).status, 400)
    const create = await request('/workflows', a, body)
    assert.equal(create.status, 201)
    const first = await create.json()
    const path = '/workflows/' + first.id
    assert.deepEqual(await (await request(path, a)).json(), first)
    assert.deepEqual(await (await request('/workflows', d)).json(), [])
    assert.equal((await request(path, d)).status, 404)
    assert.equal(
      (await request(path + '/draft', d, { ...body, baseRevision: 1 }, 'PUT')).status,
      404,
    )
    const res = await Promise.all(
      ['第一份', '第二份'].map((title) =>
        request(path + '/draft', a, { ...body, title, baseRevision: 1 }, 'PUT'),
      ),
    )
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 409])
    assert.equal((await (await request(path, a)).json()).revision, 2)
    const activity = async (token) =>
      (await (await request('/me/activity', token)).json()).filter(
        (row) => row.resourceId === first.id,
      )
    assert.deepEqual(
      (await activity(a)).map((r) => r.action),
      ['workflow.updated', 'workflow.created'],
    )
    assert.deepEqual(await activity(d), [])
    await db.query(
      "ALTER TABLE audit_events ADD CONSTRAINT reject_updates CHECK (action<>'workflow.updated') NOT VALID",
    )
    assert.equal(
      (await request(path + '/draft', a, { ...body, baseRevision: 2 }, 'PUT')).status,
      500,
    )
    assert.equal((await (await request(path, a)).json()).revision, 2)
    const profile = await (await request('/me', a)).json()
    await db.query('DELETE FROM user_roles WHERE user_id=$1', [profile.id])
    assert.equal((await request(path, a)).status, 403)
    assert.equal((await request('/workflows', a, body)).status, 403)
    assert.equal((await db.query('SELECT id FROM workflows')).length, 1)
    assert.equal((await request('/workflows', await login('approver-b'))).status, 403)
  })
})
