import assert from 'node:assert/strict'
import test from 'node:test'
import { lab, contracts as c, send } from './fixture.mjs'
test('候选用例来自原文，修改画布不会修改预期，确认后只运行隔离仿真', async (t) => {
  const { draft, browser, db } = await lab(t)
  const original = c.rewardBrief.replace('100 元', '150 元').replace('20 元', '30 元')
  const saved = await draft(c.template('reward'), c.rewardBrief)
  const page = await browser(saved.id)
  await page.getByRole('button', { name: '生成边界用例' }).click()
  assert.equal(await page.getByLabel('给助手的指令').inputValue(), c.rewardBrief)
  await send(page, original)
  await page.getByText('在沙箱核对预期').click()
  await page.getByText(/实付 ¥149\.99/).waitFor()
  assert.equal((await db.query('SELECT id FROM simulation_runs')).length, 0)
  await page.getByRole('button', { name: '确认并运行' }).click()
  await page.getByText(/笔符合预期/).waitFor()
  const [run] = await db.query('SELECT events,expected,assertions FROM simulation_runs')
  assert.deepEqual(
    run.events.map((e) => e.paidAmountFen),
    [30000, 14999, 15000, 15001, 17000],
  )
  assert.deepEqual(
    run.expected.map((e) => e.couponsFen),
    [[], [], [3000], [3000], []],
  )
  assert.ok(run.assertions.some((a) => a.differences.length))
  assert.equal((await db.query('SELECT * FROM executions')).length, 0)
  assert.deepEqual(await db.query('SELECT * FROM demo_actions'), [])
  await page.getByRole('button', { name: 'AI 预审本轮' }).click()
  await page.getByRole('button', { name: '开始预审' }).waitFor()
  assert.equal(await page.getByLabel('给助手的指令').inputValue(), original)
})
