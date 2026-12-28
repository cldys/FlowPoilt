import assert from 'node:assert/strict'
import test from 'node:test'
import { lab, contracts as c, modelReplies, send } from './fixture.mjs'

test('直接使用模型回答边界用例问题，助手不提供来源选择、知识库管理或演示入口', async (t) => {
  const { draft, browser, db, gateway } = await lab(t)
  const saved = await draft(c.emptyDocument(), c.rewardBrief)
  await modelReplies(gateway, '建议覆盖跨日复购。')
  const page = await browser(saved.id)
  const menu = page.getByRole('button', { name: '编排助手', exact: true })
  assert.equal(await menu.innerText(), '编排助手')
  assert.equal(await menu.getAttribute('title'), '编排助手')
  const panel = page.getByRole('complementary', { name: 'AI 编排助手', exact: true })
  await panel.getByRole('heading', { name: 'AI 编排助手', exact: true }).waitFor()
  await panel
    .getByText('描述营销需求，帮你搭建流程、解释分支、发现风险。', { exact: true })
    .waitFor()
  await panel
    .getByRole('log')
    .getByText(/本地模型.*指令和当前流程/)
    .waitFor()
  assert.equal(await panel.getByLabel('回复来源').count(), 0)
  assert.equal(
    await panel.getByRole('button', { name: /知识库|会员满额礼|切换到模型|预审/ }).count(),
    0,
  )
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

test('缺少模型时无法发送知识问题或编排指令，仍可检查流程且不覆盖输入', async (t) => {
  const { draft, browser, db } = await lab(t)
  const saved = await draft(c.template('reward'), c.rewardBrief)
  const page = await browser(saved.id)
  const input = page.getByLabel('给助手的指令')
  const button = (name) => page.getByRole('button', { name, exact: true })
  const warning = page.getByRole('status').filter({ hasText: '模型不可用' })
  await warning.waitFor()
  assert.doesNotMatch(await warning.innerText(), /知识库问答/)
  assert.equal(await page.getByLabel('回复来源').count(), 0)
  await input.fill('生日奖励是什么')
  assert.ok(await button('发送').isDisabled())
  await button('检查流程').click()
  const report = page.getByRole('region', { name: '流程检查报告' })
  await report.getByText('基础检查通过').waitFor()
  assert.equal(await page.getByRole('button', { name: /预审/ }).count(), 0)
  assert.equal(await input.inputValue(), '生日奖励是什么')
  assert.ok(await button('去活动预演').isEnabled())
  await input.fill('请调整金额门槛')
  assert.ok(await button('发送').isDisabled())
  assert.deepEqual(await db.query('SELECT source FROM ai_messages'), [])
  assert.deepEqual(await db.query('SELECT id FROM ai_calls'), [])
})
