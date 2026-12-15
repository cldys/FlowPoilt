import test from 'node:test'
import assert from 'node:assert/strict'
import { withHttp } from './http-fixture.mjs'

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
