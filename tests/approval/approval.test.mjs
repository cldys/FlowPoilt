import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, contracts } from '../copilot/fixture.mjs'

const approve = { decision: 'APPROVED' }
const reject = { decision: 'REJECTED', comment: '门槛错误' }
const button = (page, name) => page.getByRole('button', { name, exact: true })
test('P02 · 驳回保留理由和快照，修订后重新送审，其他运营不得访问', async (t) => {
  const { draft, api, http, browser, db } = await lab(t)
  const wrong = contracts.template('reward')
  wrong.definition.nodes.find((n) => n.id === 'condition').config.when.rules[1].value = 9900
  const old = await draft(wrong)
  const path = 'workflows/' + old.id
  const submit = path + '/submissions'
  assert.equal((await http(submit, { revision: 1 }, 'other')).status, 404)
  assert.equal((await http(submit, { revision: 1 }, 'reviewb')).status, 403)
  assert.equal((await http(submit, { revision: 1, document: old.document })).status, 400)
  const empty = await draft(contracts.emptyDocument())
  assert.equal(
    (await http('workflows/' + empty.id + '/submissions', { revision: 1 })).status,
    400,
  )
  const page = await browser(null, 'operator', '')
  await page
    .locator('.draftRow')
    .filter({ hasText: '满额礼' })
    .last()
    .getByText('提交审批', { exact: true })
    .click()
  await button(page, '确认提交').click()
  await button(page, '查看详情').click()
  await page.getByText('等待其他审批人处理。').waitFor()
  const [first] = await api('approvals')
  const detail = 'approvals/' + first.id
  assert.equal((await http(submit, { revision: 1 })).status, 409)
  assert.equal((await http(detail, undefined, 'other')).status, 404)
  assert.deepEqual(await api('approvals', undefined, 'other'), [])
  assert.equal((await http(path, undefined, 'reviewb')).status, 403)
  assert.equal(
    (await http(detail + '/decision', { decision: 'REJECTED', comment: '   ' }, 'reviewb'))
      .status,
    400,
  )
  const judge = await browser(null, 'reviewb', 'approvals')
  assert.ok(await button(judge, '驳回').isDisabled())
  await judge.getByLabel('审批意见').fill(reject.comment)
  await button(judge, '驳回').click()
  await judge.getByText(reject.comment, { exact: true }).waitFor()
  await button(page, '刷新').click()
  await page.getByText(reject.comment, { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: /发布/ }).count(), 0)
  assert.equal(
    (await http(path + '/releases', { revision: 1, approvalId: first.id })).status,
    409,
  )
  assert.deepEqual(await api(path + '/releases'), [])
  await assert.rejects(
    db.query("UPDATE workflow_versions SET title='改写' WHERE workflow_id=$1", [old.id]),
    /immutable/,
  )
  const next = await api(
    path + '/draft',
    {
      baseRevision: 1,
      title: '门槛修订',
      brief: '会员满 100 元',
      document: contracts.template('reward'),
    },
    'operator',
    'PUT',
  )
  assert.equal((await http(submit, { revision: 1 })).status, 409)
  const [sample] = await api('simulations/examples')
  await api('simulations', {
    ...sample,
    workflowId: old.id,
    definitionSnapshot: next.document.definition,
    command: { mode: 'all' },
  })
  await page.reload()
  await button(page, '提交审批').click()
  await page.getByText('送审快照 · 修订 2').waitFor()
  await page.getByText('送审时暂无匹配报告').waitFor()
  await button(page, '查看流程').click()
  await button(page, '对比上次送审内容').click()
  await page.getByLabel('送审版本对比').getByText('门槛修订').waitFor()
  await page.keyboard.press('Escape')
  const rows = await api('approvals')
  assert.deepEqual(
    rows.map((r) => [r.revision, r.status, r.comment]),
    [
      [2, 'PENDING', ''],
      [1, 'REJECTED', reject.comment],
    ],
  )
  const current = await api('approvals/' + rows[0].id, undefined, 'reviewb')
  assert.deepEqual(current.previous.document, wrong)
  assert.deepEqual(current.document, next.document)
  assert.equal((await api(detail)).report, null)
  await page.setViewportSize({ width: 1024, height: 768 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})
test('旧单轮记录没有规则原文，不能写入新申请的预演摘要', async (t) => {
  const { draft, api, http } = await lab(t)
  const flow = await draft()
  const path = 'workflows/' + flow.id
  const [sample] = await api('simulations/examples')
  const run = (name, overrides = {}) =>
    api('simulations', {
      ...sample,
      name,
      workflowId: flow.id,
      definitionSnapshot: flow.document.definition,
      command: { mode: 'all' },
      ...overrides,
    })
  await run('初次预检')
  const expected = structuredClone(sample.expected)
  expected.find((e) => e.orderId === 'O03').couponsFen = [1000]
  const failed = await run('券面额不符', { expected })
  await run('无断言', { expected: undefined })
  await run('未完成', { command: { mode: 'step' } })
  const other = contracts.template('reward').definition
  other.nodes.find((n) => n.type === 'coupon').config.amountFen = 3000
  await run('不同画布', { definitionSnapshot: other })
  await run('其他活动', { workflowId: (await draft()).id })

  const next = await api(
    path + '/draft',
    { baseRevision: 1, title: flow.title, brief: '更新说明', document: flow.document },
    'operator',
    'PUT',
  )
  const request = await api(path + '/submissions', { revision: next.revision })
  const snapshot = () => api('approvals/' + request.id, undefined, 'reviewb')
  assert.equal(next.revision, 2)
  assert.equal((await snapshot()).report, null)
  assert.equal((await http('simulations/' + failed.id, undefined, 'reviewb')).status, 403)
  await run('送审后复测')
  assert.equal((await snapshot()).report, null)
})
test('P01 P04 · 管理员不能自审，并发审批只写一条决定及审计', async (t) => {
  const { api, http, db, actors } = await lab(t)
  for (let i = 0; i < 5; i++) {
    const draft = await api(
      'workflows',
      { title: '审核', brief: '', document: contracts.template('reward') },
      'admin',
    )
    const a = await api('workflows/' + draft.id + '/submissions', { revision: 1 }, 'admin')
    const path = 'approvals/' + a.id
    for (const actor of ['admin', 'operator'])
      assert.equal((await http(path + '/decision', approve, actor)).status, 403)
    assert.equal((await api(path, undefined, 'admin')).status, 'PENDING')
    if (!i) await api(path + '/decision', approve, 'reviewb')
    else {
      const res = await Promise.all([
        http(path + '/decision', approve, 'reviewb'),
        http(path + '/decision', reject, 'reviewc'),
      ])
      assert.deepEqual(res.map((r) => r.status).sort(), [201, 409])
      assert.match((await res.find((r) => r.status === 409).json()).message, /状态已变化/)
    }
    const result = await api(path, undefined, 'admin')
    const actor = result.status === 'APPROVED' ? actors.reviewb : actors.reviewc
    assert.equal(result.reviewerId, actor.id)
    assert.deepEqual(
      await db.query(
        'SELECT actor_id,action FROM audit_events WHERE resource_id=$1 ORDER BY id',
        [a.id],
      ),
      [
        { actor_id: actors.admin.id, action: 'approval.submitted' },
        { actor_id: actor.id, action: 'approval.' + result.status.toLowerCase() },
      ],
    )
  }
})
test('P08 · 管理员撤权后旧页面提交被拒绝，撤权有审计', async (t) => {
  const { api, http, draft, browser, actors, db } = await lab(t)
  const flow = await draft()
  const a = await api('workflows/' + flow.id + '/submissions', { revision: 1 })
  const page = await browser(null, 'reviewb', 'approvals')
  await button(page, '通过审批').waitFor()
  const revoke = 'approvers/' + actors.reviewb.id + '/revoke'
  assert.equal((await http(revoke, {})).status, 403)
  assert.equal((await api('approvers', undefined, 'admin')).length, 2)
  await api(revoke, {}, 'admin')
  await button(page, '通过审批').click()
  await page.getByText('当前账号没有操作权限').waitFor()
  assert.equal((await http('approvals', undefined, 'reviewb')).status, 403)
  assert.equal((await api('approvals/' + a.id)).status, 'PENDING')
  assert.deepEqual(
    await db.query(
      "SELECT action,actor_id,resource_id FROM audit_events WHERE action IN ('approval.approved','approval.revoked')",
    ),
    [{ action: 'approval.revoked', actor_id: actors.admin.id, resource_id: actors.reviewb.id }],
  )
})

test('删除待发布活动后审批中心保留只读送审快照', async (t) => {
  const { draft, api, http, browser } = await lab(t)
  const path = 'workflows/' + (await draft()).id
  const { id } = await api(path + '/submissions', { revision: 1 })
  await api('approvals/' + id + '/decision', { ...approve, comment: '已核对规则' }, 'reviewb')
  assert.equal((await http(path, { revision: 1 }, 'operator', 'DELETE')).status, 204)
  const page = await browser(null, 'operator', 'approvals')
  await page.getByText('已核对规则', { exact: true }).waitFor()
  await page.getByText(/活动已删除/).waitFor()
  assert.equal(
    await page.getByRole('button', { name: /发布修订|修改草稿|操作时间线/ }).count(),
    0,
  )
  assert.equal(await page.getByRole('alert').count(), 0)
  await page.goto(page.url().split('#')[0] + '#/approvals/' + path.split('/')[1] + '/1')
  await page.reload()
  await page.getByText(/活动已删除/).waitFor()
  assert.equal(await page.getByRole('alert').count(), 0)
})
