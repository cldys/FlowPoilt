import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { readFile } from 'node:fs/promises'
import { runtimeQueue } from '../../apps/worker/dist/runtime.js'
import { contracts, send, modelReplies } from '../copilot/fixture.mjs'
import { releaseLab } from './fixture.mjs'

const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
const visible = (page, text) => page.getByText(text, { exact: true }).first().waitFor()
async function ledger(db) {
  const tables = [
    'demo_actions',
    'demo_customers',
    'demo_inventory',
    'demo_orders',
    'executions',
    'execution_events',
    'node_executions',
    'execution_outbox',
    'ai_calls',
  ]
  return Object.fromEntries(
    await Promise.all(
      tables.map(async (name) => [
        name,
        await db.query('SELECT * FROM ' + name + ' t ORDER BY to_jsonb(t)'),
      ]),
    ),
  )
}
async function completed(api, id) {
  for (let i = 0; i < 100; i++) {
    const result = await api('executions/' + id)
    if (result.status === 'SUCCEEDED') return result
    assert.equal(result.status, 'READY')
    await pause(70)
  }
  assert.fail('等待演示事件处理超时')
}
async function repaired(f) {
  await modelReplies(f.gateway, {
    kind: 'create',
    definition: contracts.template('reward').definition,
  })
  const saved = await f.draft(contracts.emptyDocument(), contracts.rewardBrief)
  const page = await f.browser(saved.id)
  await send(page, contracts.rewardBrief)
  await click(page, '确认应用')
  await page.locator('.nodeCard').first().waitFor()
  await click(page, '保存')
  await visible(page, '修订 2 · 已保存')
  const original = await f.api('workflows/' + saved.id)
  assert.deepEqual(original.document.definition, contracts.template('reward').definition)
  // Seed historical, independently confirmed expectations before the workflow regresses.
  const sourceDefinition = original.document.definition
  const { count, angles } = contracts.recommendScenes(contracts.rewardBrief, sourceDefinition)
  const { scenes } = contracts.generateScenes(contracts.rewardBrief, sourceDefinition, {
    mode: 'new',
    count,
    angles,
    focus: '',
  })
  await f.api('rehearsals/sets', {
    workflowId: saved.id,
    requestId: crypto.randomUUID(),
    sourceDefinition,
    name: '会员满额礼 · 历史回归',
    brief: '',
    scenes,
  })
  const bad = structuredClone(original.document)
  bad.definition.nodes.find((n) => n.type === 'condition').config.when.rules[1].operator = 'gt'
  bad.definition.nodes.find((n) => n.type === 'coupon').config.limit = 'day'
  await f.update(original, bad)
  await page.reload()
  await visible(page, '修订 3 · 已保存')
  await click(page, '活动预演')
  await click(page, '从历史场景选择')
  await click(page, '使用这组场景')
  await visible(page, '选中 6 个场景，共 8 笔事件')
  await click(page, '执行用例（6）')
  await visible(page, '失败 2')
  await click(page, '定位金额判断')
  await page.getByLabel('比较方式').last().selectOption('gte')
  await click(page, '定位限领规则')
  await page.getByLabel('限领规则').selectOption('campaign')
  await click(page, '全部重新预演')
  await visible(page, '通过 6')
  await visible(page, '2 个已修复')
  await click(page, '保存')
  await visible(page, '修订 4 · 已保存')
  const fixed = await f.api('workflows/' + saved.id)
  assert.deepEqual(fixed.document.definition, original.document.definition)
  await page.evaluate(() => (location.hash = ''))
  return { page, fixed }
}

test(
  'T06–T08 · 修复版送审发布、队列逐单跨日执行、筛选回放与账本对账',
  { timeout: 75000 },
  async (t) => {
    const port = Number(process.env.FLOWPILOT_LAB_REDIS_PORT)
    assert.ok(
      Number.isInteger(port) && port > 0 && port <= 65535,
      '请指定临时 Redis 端口 FLOWPILOT_LAB_REDIS_PORT',
    )
    const vector = JSON.parse(
      await readFile(new URL('../../fixtures/five-orders.json', import.meta.url), 'utf8'),
    )
    const f = await releaseLab(t)
    const { api, http, actors, db, browser } = f
    const { page, fixed } = await repaired(f)
    const path = 'workflows/' + fixed.id
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    const initial = await ledger(db)
    assert.deepEqual(initial.demo_actions, [])
    assert.deepEqual(
      initial.ai_calls.map((call) => call.prompt_version),
      ['copilot-v5'],
    )
    await click(page, '提交审批')
    await click(page, '确认提交')
    await click(page, '查看审批进度')
    await visible(page, '等待其他审批人处理。')
    await page.keyboard.press('Escape')
    const reviewer = await browser(null, 'reviewb', '')
    await click(reviewer, '去审批')
    await visible(reviewer, '送审快照 · 修订 4')
    await click(reviewer, '查看预演报告')
    const report = reviewer.getByRole('dialog', { name: '送审材料' })
    await visible(report, '会员满额礼 · 历史回归')
    for (const label of [
      '整组 6 个场景',
      '通过 6',
      '失败 0',
      '潜在风险 0',
      '未验证 0',
      '待确认问题 0',
    ])
      await visible(report, label)
    await report.getByLabel('场景明细').waitFor()
    await click(report, '活动流程')
    await report.locator('.react-flow__node[data-id="condition"]').click()
    const panel = report.getByLabel('节点详情', { exact: true })
    await panel.getByText(/是否会员 = 是 且 实付金额 ≥ 100 元/).waitFor()
    await panel.getByText(/¥20 · 活动期间每人一次/).waitFor()
    await click(report, '关闭')
    await click(reviewer, '通过审批')
    await reviewer.locator('.snapshot .APPROVED').waitFor()
    await click(page, '刷新活动')
    await click(page, '发布活动')
    await click(page, '确认发布')
    await click(page, '版本历史')
    await visible(page, '当前生效 · 修订 4')
    await page.getByRole('button', { name: '恢复修订 4' }).waitFor()
    const [a] = await api('approvals')
    assert.ok(Date.parse(a.submittedAt) <= Date.parse(a.decidedAt))
    const [r] = await api(path + '/releases')
    assert.deepEqual(
      [
        a.submitterId,
        a.reviewerId,
        a.status,
        a.revision,
        r.approvalId,
        r.revision,
        r.publisher,
      ],
      [actors.operator.id, actors.reviewb.id, 'APPROVED', 4, a.id, 4, 'operator'],
    )
    assert.deepEqual(
      (
        await db.query(
          'SELECT action,actor_id FROM audit_events WHERE resource_id=$1 ORDER BY id',
          [a.id],
        )
      ).map((e) => [e.action, e.actor_id]),
      [
        ['approval.submitted', actors.operator.id],
        ['approval.approved', actors.reviewb.id],
        ['workflow.published', actors.operator.id],
      ],
    )
    assert.deepEqual(await ledger(db), initial)
    process.env.FLOWPILOT_AI_PROVIDER = 'off'
    const worker = runtimeQueue(
      db,
      { DB_NAME: db.options.database, REDIS_HOST: '127.0.0.1', REDIS_PORT: port },
      (e) => errors.push(e.message),
    )
    try {
      await worker.ready()
      const receipts = []
      for (const event of vector.events) {
        await f.clock(event.occurredAt)
        if (receipts.length) await page.locator('.top nav').getByText('执行中心').click()
        await click(page, '发送演示事件')
        await page.getByLabel('订单样例').selectOption(event.eventId)
        const response = page.waitForResponse(
          (r) => r.url().endsWith('/api/published-events') && r.request().method() === 'POST',
        )
        await click(page, '发送事件')
        const res = await response
        assert.deepEqual(res.request().postDataJSON(), { ...event, workflowId: fixed.id })
        assert.equal(res.status(), 201)
        const run = await completed(api, (await res.json()).id)
        assert.equal(run.source, 'published')
        assert.ok(
          run.actions.every((a) => Date.parse(a.createdAt) === Date.parse(event.occurredAt)),
        )
        assert.equal(run.revision, 4)
        assert.equal(Date.parse(run.createdAt), Date.parse(event.occurredAt))
        assert.equal(run.issued, vector.expected.correct.newCouponsByOrder[event.orderId])
        assert.deepEqual(
          run.actions.filter((a) => a.outcome === '已发放').map((a) => a.amount),
          run.issued ? [2000] : [],
        )
        receipts.push(run)
      }
      assert.deepEqual(
        receipts.map((r) => r.reason),
        ['未达标', '未达标', '发券完成', '发券完成', '已领取'],
      )
      assert.deepEqual(
        receipts.map((r) => r.steps[2].port),
        ['no', 'no', 'yes', 'yes', 'yes'],
      )
      assert.equal(receipts[0].steps[1].output.isMember, false)
      assert.equal(receipts[1].event.paidAmountFen, 9999)
      const before = await ledger(db)
      assert.equal(before.demo_inventory[0].remaining, 8)
      assert.equal(before.demo_orders.length, 5)
      assert.equal(before.executions.length, 5)
      assert.deepEqual(
        before.demo_actions
          .filter((a) => a.outcome === '已发放')
          .map((a) => a.user_id)
          .sort(),
        ['U03', 'U04'],
      )
      assert.deepEqual(
        before.demo_actions.map((a) => a.outcome).sort(),
        ['已发放', '已发放', '已领取'].sort(),
      )
      assert.ok(before.execution_outbox.every((row) => row.done_at))
      const search = 'executions?source=published&workflowId=' + fixed.id + '&revision='
      assert.equal((await api(search + 4)).length, 5)
      assert.deepEqual(await api(search + 4, undefined, 'other'), [])
      assert.deepEqual(await api(search + 3), [])
      assert.deepEqual(await api('executions?source=test'), [])
      assert.equal((await http(search + '0')).status, 400)
      const writes = []
      page.on('request', (req) => {
        if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/auth/activity')
          return
        if (req.method() !== 'GET') writes.push(req.method())
      })
      for (const i of [2, 4]) {
        await page.locator('.top nav').getByText('执行中心').click()
        await page.getByLabel('筛选活动').selectOption(fixed.id)
        await page.getByLabel('筛选来源').selectOption('published')
        await page.getByLabel('筛选修订').fill('3')
        await visible(page, '当前结果 0 笔 · 成功发券 0 张')
        await page.getByLabel('筛选修订').fill('4')
        await visible(page, '当前结果 5 笔 · 成功发券 2 张')
        const run = receipts[i]
        await page.locator('.runs .row').filter({ hasText: run.orderId }).click()
        await click(page, '只读回放')
        await visible(page, '此时还没有动作流水。')
        assert.equal(await page.getByRole('button', { name: '再次测试' }).count(), 0)
        for (let n = 0; n < run.version; n++) await page.getByLabel('下一步').click()
        const receipt = page.locator('.receipt')
        await receipt.getByText(i === 2 ? '已发放' : '已领取', { exact: true }).waitFor()
        await page.reload()
        await page.locator('.receipt').waitFor()
        assert.deepEqual(await api('executions/' + run.id), run)
      }
      await click(page, '工作台')
      const table = page.getByRole('table', { name: '我的营销活动' })
      await table.getByRole('cell', { name: '已发布' }).waitFor()
      assert.deepEqual(await table.getByRole('cell', { name: 'V4' }).allTextContents(), [
        'V4',
        'V4',
      ])
      assert.deepEqual(writes, [])
      assert.deepEqual(await ledger(db), before)
      assert.deepEqual(errors, [])
    } finally {
      await worker.close()
    }
  },
)
