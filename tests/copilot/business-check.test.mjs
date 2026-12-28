import test from 'node:test'
import assert from 'node:assert/strict'
import { contracts as c, lab } from './fixture.mjs'

async function open(t, model) {
  const fixture = await lab(t)
  if (model) await fixture.gateway(model)
  const saved = await fixture.draft(c.template('reward'), c.rewardBrief)
  const page = await fixture.browser(saved.id, 'operator', 'workflows/' + saved.id)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await click('仿真预检')
  await page.getByLabel('仿真用例', { exact: true }).waitFor()
  assert.ok(
    await page.getByRole('button', { name: '智能生成用例' }).count(),
    '仿真面板应提供业务用例生成入口',
  )
  await click('智能生成用例')
  const dialog = page.getByRole('dialog', { name: '生成业务预检用例' })
  assert.equal(await dialog.getByLabel('活动规则原文').inputValue(), c.rewardBrief)
  return { ...fixture, page, click, saved, dialog }
}

test('本地预检覆盖独立门槛、重复和库存，修改一笔预期后独立判定并复测', async (t) => {
  const { page, click, db, api, saved, dialog } = await open(t)
  await page.setViewportSize({ width: 1280, height: 800 })
  await click('本地生成')
  const table = dialog.getByRole('table')
  await table.waitFor()
  assert.match(await table.innerText(), /库存/)
  assert.match(await table.innerText(), /跨日|次日/)
  const inputs = table.getByLabel(/预期积分/)
  const count = await inputs.count()
  assert.ok(count >= 7)
  await inputs.first().fill('-1')
  await click('使用候选用例')
  await dialog.getByRole('alert').waitFor()
  await inputs.first().fill('35')
  await click('使用候选用例')
  assert.equal((await db.query('SELECT id FROM simulation_runs')).length, 0)
  await click('确认并运行')
  await page.getByText('1 笔风险', { exact: true }).waitFor()
  const [row] = await db.query('SELECT assertions,expected FROM simulation_runs')
  assert.equal(row.expected[0].points, 35)
  assert.equal(row.assertions[0].actual.points, 0)
  assert.deepEqual(
    row.assertions.filter((a) => a.differences.length).map((a) => a.eventId),
    [row.expected[0].eventId],
  )
  await click('按当前画布重跑')
  await page.getByText(/上轮 .*笔符合预期/).waitFor()
  const runs = await db.query('SELECT expected,events FROM simulation_runs')
  assert.equal(runs.length, 2)
  assert.deepEqual(runs[1], runs[0])
  assert.deepEqual(await api('ai/calls'), [])
  assert.equal((await db.query('SELECT id FROM executions')).length, 0)
  assert.equal((await db.query('SELECT * FROM demo_actions')).length, 0)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})

test('模型生成用例可澄清和重试，确认前不执行，复测与回放独立于原文预审', async (t) => {
  const at = '2026-12-16T10:00:00+08:00'
  const sample = {
    name: '测试门槛',
    initialState: {
      startAt: at,
      openingStock: 5,
      users: [
        { userId: 'U1', isMember: true },
        { userId: 'U2', isMember: true },
      ],
    },
    events: [
      {
        type: 'order.paid',
        eventId: 'A',
        userId: 'U1',
        orderId: 'O1',
        paidAmountFen: 9999,
        occurredAt: at,
      },
      {
        type: 'order.paid',
        eventId: 'B',
        userId: 'U2',
        orderId: 'O2',
        paidAmountFen: 10000,
        occurredAt: at,
      },
    ],
    expected: [
      { eventId: 'A', userId: 'U1', orderId: 'O1', couponsFen: [], points: 0, sms: 0 },
      { eventId: 'B', userId: 'U2', orderId: 'O2', couponsFen: [3000], points: 0, sms: 0 },
    ],
  }
  const outputs = [
    { questions: ['请确认券面额'] },
    {},
    { sample, purposes: { A: '差一分应拦截', B: '满额即发 30 元券' } },
  ]
  let n = 0
  const { page, click, db, dialog } = await open(t, (_, frame) => {
    frame({
      choices: [{ delta: { content: JSON.stringify(outputs[n++]) }, finish_reason: 'stop' }],
    })
  })
  assert.equal(n, 0)
  await click('AI 生成')
  await dialog.getByText(/请确认券面额/).waitFor()
  const changed = c.rewardBrief.replace('20 元券', '30 元券')
  await dialog.getByLabel('活动规则原文').fill(changed)
  await click('AI 生成')
  await dialog.getByRole('alert').waitFor()
  assert.equal(await dialog.getByRole('table').count(), 0)
  await click('AI 生成')
  await dialog.getByText('差一分应拦截').waitFor()
  assert.equal((await db.query('SELECT id FROM simulation_runs')).length, 0)
  await click('使用候选用例')
  await click('编辑用例')
  await click('使用此用例')
  await click('确认并运行')
  await page.getByText('1 笔风险', { exact: true }).waitFor()
  const preReview = page.getByRole('button', { name: /预审/ })
  assert.equal(await preReview.count(), 0)
  await click('按当前画布重跑')
  await page.getByText(/上轮 1 \/ 2 笔符合预期/).waitFor()
  const runs = await db.query('SELECT expected FROM simulation_runs')
  assert.equal(runs.length, 2)
  for (const { expected } of runs) assert.deepEqual(expected[1].couponsFen, [3000])
  await page.getByLabel('历史报告', { exact: true }).selectOption({ index: 1 })
  await page.getByText('只读回放', { exact: true }).waitFor()
  await page.getByText('1 笔风险', { exact: true }).waitFor()
  assert.equal(await preReview.count(), 0)
  assert.equal(n, 3)
})

test('调整模拟库存后按新数据判定，风险定位自动滚动到出错订单', async (t) => {
  const { page, click, dialog } = await open(t)
  await page.setViewportSize({ width: 1366, height: 768 })
  await click('本地生成')
  await dialog.getByLabel('每种券的初始库存').fill('4')
  await click('使用候选用例')
  await click('确认并运行')
  await click('1 笔风险')
  const row = page.locator('.labOrders [aria-pressed="true"]')
  assert.match(await row.innerText(), /O08/)
  assert.match(await row.innerText(), /原始设计/)
  assert.match(await page.locator('.labStatus').innerText(), /已人工调整/)
  assert.ok(
    await row.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return (
        rect.bottom <= innerHeight && rect.top >= el.parentElement.getBoundingClientRect().top
      )
    }),
    '最后一笔风险应自动可见',
  )
  assert.doesNotMatch(
    await page.getByLabel('仿真用例', { exact: true }).locator('option:checked').innerText(),
    /库存 3 张/,
  )
})

test('临时回放历史不替换已经调整但未运行的候选', async (t) => {
  const { page, click, dialog } = await open(t)
  await page.keyboard.press('Escape')
  await click('确认并运行')
  await page.getByText('5 / 5 笔符合预期', { exact: true }).waitFor()
  await click('智能生成用例')
  await click('本地生成')
  await dialog.getByLabel('每种券的初始库存').fill('17')
  await click('使用候选用例')
  await page.getByLabel('历史报告', { exact: true }).selectOption({ index: 1 })
  await page.getByText('只读回放', { exact: true }).waitFor()
  await page.getByLabel('仿真用例', { exact: true }).selectOption('-1')
  assert.match(await page.locator('.labStatus').innerText(), /已人工调整/)
  await click('智能生成用例')
  assert.equal(await dialog.getByLabel('每种券的初始库存').inputValue(), '17')
})

test('停止后仍保留原用例，不接受迟到的预检响应', async (t) => {
  const wait = Promise.withResolvers()
  const started = Promise.withResolvers()
  const { page, click, dialog, db } = await open(t, async (_, frame) => {
    started.resolve()
    await wait.promise
    frame({
      choices: [
        {
          delta: { content: JSON.stringify({ questions: ['迟到的问题'] }) },
          finish_reason: 'stop',
        },
      ],
    })
  })
  try {
    await click('AI 生成')
    await started.promise
    await click('停止生成')
    await dialog.getByText(/已停止/).waitFor()
  } finally {
    wait.resolve()
  }
  await click('本地生成')
  await dialog.getByRole('table').waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal((await db.query('SELECT id FROM simulation_runs')).length, 0)
  assert.equal(await page.getByLabel('仿真用例', { exact: true }).inputValue(), '0')
})
