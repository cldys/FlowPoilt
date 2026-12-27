import assert from 'node:assert/strict'
import test from 'node:test'
import { lab, contracts as c, modelReplies, send } from './fixture.mjs'

test('默认模型回答边界用例问题，不再提供固定场景和演示入口', async (t) => {
  const { draft, browser, db, gateway } = await lab(t)
  const saved = await draft(c.emptyDocument(), c.rewardBrief)
  await modelReplies(gateway, '建议覆盖跨日复购。')
  const page = await browser(saved.id)
  const source = page.getByLabel('回复来源')
  assert.equal(await source.inputValue(), 'model')
  assert.deepEqual(
    await source.locator('option').evaluateAll((options) => options.map((o) => o.value)),
    ['model', 'knowledge'],
  )
  assert.equal(await page.getByRole('button', { name: /会员满额礼|切换到模型/ }).count(), 0)
  const instruction = '请为会员满额礼生成边界用例'
  await send(page, instruction)
  await page.getByText('建议覆盖跨日复购。').waitFor()
  await page.getByText('已完成', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: '在沙箱核对预期' }).count(), 0)
  assert.deepEqual(await db.query('SELECT source, instruction FROM ai_messages'), [
    { source: 'model', instruction },
  ])
  assert.deepEqual(await db.query('SELECT id FROM simulation_runs'), [])
})

test('缺少模型不提交编排与预审，仍可选择知识库问答', async (t) => {
  const { draft, browser, db } = await lab(t)
  const saved = await draft(c.template('reward'), c.rewardBrief)
  const page = await browser(saved.id)
  const source = page.getByLabel('回复来源')
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.getByRole('status').filter({ hasText: '模型不可用' }).waitFor()
  await page.getByLabel('给助手的指令').fill('请调整金额门槛')
  assert.ok(await button('发送').isDisabled())
  await source.selectOption('knowledge')
  await send(page, '生日奖励是什么')
  await page.getByText(/未找到依据/).waitFor()
  await button('规则预审').click()
  assert.equal(await source.inputValue(), 'model')
  assert.equal(await page.getByLabel('给助手的指令').inputValue(), c.rewardBrief)
  assert.ok(await button('开始预审').isDisabled())
  await button('取消预审').click()
  await source.selectOption('knowledge')
  assert.deepEqual(await db.query('SELECT source FROM ai_messages'), [{ source: 'knowledge' }])
  assert.deepEqual(await db.query('SELECT id FROM ai_calls'), [])
})
