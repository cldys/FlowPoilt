import test from 'node:test'
import assert from 'node:assert/strict'
import { withHttp } from './http-fixture.mjs'
import { fixture } from './runtime-fixture.mjs'

const list = '/workflows?includeStatus=1&includeActions=1'
const first = { revision: 1 }
const edit = { baseRevision: 1, title: '新修订', brief: '' }

test('删除只限本人并校验修订，审计失败回滚，重复删除只记一次', async (t) => {
  await withHttp(t, async (ctx) => {
    const { db, request, login } = ctx
    const { api, draft, token } = await fixture(ctx)
    const { id } = await draft()
    const path = '/workflows/' + id
    const remove = (cookie = token, body = first) => request(path, cookie, body, 'DELETE')
    assert.equal((await remove('')).status, 401)
    assert.equal((await remove(await login('operator-d'))).status, 404)
    assert.equal((await remove(await login('approver-b'))).status, 403)
    assert.equal((await remove(token, {})).status, 400)
    assert.equal((await remove(token, { revision: 2 })).status, 409)
    assert.equal((await api(list))[0].canDelete, true)
    await db.query(
      "ALTER TABLE audit_events ADD CONSTRAINT reject_delete CHECK (action<>'workflow.deleted')",
    )
    assert.equal((await remove()).status, 500)
    assert.equal((await api(path)).id, id)
    await db.query('ALTER TABLE audit_events DROP CONSTRAINT reject_delete')
    const attempts = await Promise.all([remove(), remove()])
    assert.deepEqual(attempts.map((r) => r.status).sort(), [204, 404])
    assert.deepEqual(await api(list), [])
    assert.deepEqual(await api('/workflows'), [])
    assert.deepEqual(
      (await api('/me/activity')).filter((r) => r.resourceId === id).map((r) => r.action),
      ['workflow.deleted', 'workflow.created'],
    )
    assert.deepEqual(
      await db.query(
        'SELECT revision,deleted_at IS NOT NULL AS deleted FROM workflows WHERE id=$1',
        [id],
      ),
      [{ revision: 1, deleted: true }],
    )
    assert.deepEqual(
      await db.query('SELECT revision FROM workflow_versions WHERE workflow_id=$1', [id]),
      [first],
    )
    const deletion = db.migrations.findIndex(
      (m) => m.constructor.name === 'CampaignDeletion1797292819000',
    )
    assert.ok(deletion >= 0)
    for (let i = db.migrations.length - 1; i > deletion; i--) await db.undoLastMigration()
    await assert.rejects(db.undoLastMigration(), /已删除的营销活动/)
    assert.deepEqual(await api(list), [])
  })
})

test('旧版待审、已生效均保护新稿，驳回后可以删除并保留意见', async (t) => {
  await withHttp(t, async (ctx) => {
    const { request, login } = ctx
    const { api, draft, token } = await fixture(ctx)
    const reviewer = await login('approver-b')
    for (const publish of [false, true]) {
      const { id } = await draft()
      const path = '/workflows/' + id
      const { id: approvalId } = await api(path + '/submissions', first)
      const approval = '/approvals/' + approvalId
      const allowed = async () => (await api(list)).find((w) => w.id === id).canDelete
      const remove = (revision) => request(path, token, { revision }, 'DELETE')
      assert.equal(await allowed(), false)
      assert.equal((await remove(1)).status, 409)
      await api(path + '/draft', edit, 'PUT')
      assert.equal(await allowed(), false)
      assert.equal((await remove(2)).status, 409)
      const decision = publish ? 'APPROVED' : 'REJECTED'
      assert.ok(
        (await request(approval + '/decision', reviewer, { decision, comment: '保留意见' })).ok,
      )
      assert.equal(await allowed(), true)
      assert.equal((await remove(1)).status, 409)
      if (publish) {
        await api(path + '/releases', { ...first, approvalId })
        assert.equal(await allowed(), false)
        assert.equal((await remove(2)).status, 409)
        assert.equal((await api(path + '/releases'))[0].current, true)
      } else {
        assert.equal((await remove(2)).status, 204)
        assert.equal((await api(approval)).comment, '保留意见')
      }
    }
  })
})

test('待发布活动删除后保留快照和已有执行，旧页面不能编辑、发布或启动操作', async (t) => {
  await withHttp(t, async (ctx) => {
    const { request, login } = ctx
    const { api, draft, token, start, drain } = await fixture(ctx)
    const flow = await draft()
    const { id: workflowId, document } = flow
    const path = '/workflows/' + workflowId
    const { id: approvalId } = await api(path + '/submissions', first)
    const approval = '/approvals/' + approvalId
    const reviewer = await login('approver-b')
    assert.ok((await request(approval + '/decision', reviewer, { decision: 'APPROVED' })).ok)
    const before = await api(approval)
    const session = await api('/ai/sessions', { workflowId })
    const [example] = await api('/simulations/examples')
    const simulation = { ...example, workflowId, definitionSnapshot: document.definition }
    const report = await api('/simulations', simulation)
    const execution = await start(flow)
    assert.equal((await request(path, token, first, 'DELETE')).status, 204)
    assert.deepEqual(await (await request(approval, reviewer)).json(), {
      ...before,
      workflowDeleted: true,
    })
    assert.equal((await drain(execution)).status, 'SUCCEEDED')
    assert.equal((await api('/executions/' + execution.id)).status, 'SUCCEEDED')
    for (const [url, body, method] of [
      [path],
      [path + '/versions/1'],
      [path + '/timeline'],
      [path + '/releases'],
      [path + '/validate', document],
      [path + '/draft', edit, 'PUT'],
      [path + '/submissions', first],
      [path + '/releases', { ...first, approvalId }],
      [path + '/restore', { ...first, baseRevision: 1 }],
      ['/ai/sessions', { workflowId }],
      [
        '/ai/sessions/' + session.id + '/messages',
        { ...first, source: 'model', document, instruction: '解释流程' },
      ],
      ['/simulations', simulation],
      ['/simulations/' + report.id],
      [
        '/simulations/' + report.id + '/advance',
        { version: report.version, command: { mode: 'all' } },
      ],
      ['/demo/inventory', { workflowId, template: 'test', remaining: 3 }, 'PUT'],
      [
        '/events',
        { ...first, workflowId, type: 'user.registered', userId: 'U03', eventId: 'new' },
      ],
      [
        '/published-events',
        { workflowId, type: 'user.registered', userId: 'U03', eventId: 'new' },
      ],
    ])
      assert.equal((await request(url, token, body, method)).status, 404, url)
    assert.deepEqual(await api('/simulations?workflowId=' + workflowId), [])
  })
})

test('送审或发布与删除并发时只有一方成功', async (t) => {
  await withHttp(t, async (ctx) => {
    const { request, login } = ctx
    const { api, draft, token } = await fixture(ctx)
    for (const publish of [false, true]) {
      const path = '/workflows/' + (await draft()).id
      let action
      if (publish) {
        const { id } = await api(path + '/submissions', first)
        assert.ok(
          (
            await request('/approvals/' + id + '/decision', await login('approver-b'), {
              decision: 'APPROVED',
            })
          ).ok,
        )
        action = request(path + '/releases', token, { ...first, approvalId: id })
      } else action = request(path + '/submissions', token, first)
      const [write, remove] = await Promise.all([action, request(path, token, first, 'DELETE')])
      assert.deepEqual([write.status, remove.status], write.ok ? [201, 409] : [404, 204])
    }
  })
})
