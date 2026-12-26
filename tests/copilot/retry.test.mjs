import assert from 'node:assert/strict'
import test from 'node:test'
import { contracts, lab, send } from './fixture.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })

function messages(page) {
  const sent = []
  page.on('request', (req) => {
    if (req.url().endsWith('/messages')) sent.push(req.postDataJSON())
  })
  return sent
}

test('重新生成只重发一次原问题，读取最新画布并保留输入，提案仍需确认', async (t) => {
  const { draft, browser, gateway, api } = await lab(t)
  const saved = await draft()
  let calls = 0
  await gateway((_, frame, res) => {
    if (++calls === 1) return res.end()
    const args = JSON.stringify({ edit: { kind: 'threshold', thresholdFen: 15000 } })
    const delta = { tool_calls: [{ index: 0, function: { name: 'propose', arguments: args } }] }
    frame({ choices: [{ delta, finish_reason: 'tool_calls' }] })
  })
  const page = await browser(saved.id)
  const sent = messages(page)
  const instruction = '只把金额门槛调到 150 元'
  await button(page, '切换到模型').click()
  await send(page, instruction)
  await page.getByText(/模型连接中断/).waitFor()
  await page.locator('.react-flow__node[data-id="coupon"]').click()
  await page.getByLabel('券面额（元）').fill('42')
  await button(page, '保存').click()
  await page.getByText('修订 2 · 已保存').waitFor()
  await button(page, 'Copilot').click()
  await page.getByLabel('回复来源').selectOption('demo')
  const input = page.getByLabel('给助手的指令')
  await input.fill('先留在输入框')
  assert.equal(sent.length, 1)
  const retry = button(page, '重新生成')
  assert.equal(await retry.count(), 1)
  await retry.evaluate((el) => {
    el.click()
    el.click()
  })
  await button(page, '确认应用').waitFor()
  assert.equal(sent.length, 2)
  assert.equal(calls, 2)
  assert.equal(sent[1].source, 'model')
  assert.equal(sent[1].instruction, instruction)
  assert.equal(sent[1].revision, 2)
  assert.equal(
    sent[1].document.definition.nodes.find((n) => n.type === 'coupon').config.amountFen,
    4200,
  )
  assert.equal(await input.inputValue(), '先留在输入框')
  assert.equal(await page.locator('.editor').getAttribute('data-dirty'), 'false')
  await button(page, '确认应用').click()
  await page.getByText(/已应用到画布/).waitFor()
  assert.equal(await page.locator('.editor').getAttribute('data-dirty'), 'true')
  assert.equal((await api('workflows/' + saved.id)).revision, 2)
})

test('重新生成报告预审时保留原文和对应的仿真报告', async (t) => {
  const { draft, browser, gateway, api } = await lab(t)
  const saved = await draft(contracts.template('reward'), contracts.rewardBrief)
  let calls = 0
  await gateway((_, frame, res) => {
    if (++calls === 1) return res.end()
    frame({ choices: [{ delta: { content: '{"findings":[]}' }, finish_reason: 'stop' }] })
  })
  const page = await browser(saved.id)
  const sent = messages(page)
  await button(page, '仿真预检').click()
  await button(page, '确认并运行').click()
  await button(page, 'AI 预审本轮').click()
  await button(page, '切换到模型').click()
  await button(page, '开始预审').click()
  await page.getByText(/模型连接中断/).waitFor()
  const retry = button(page, '重新生成')
  assert.equal(await retry.count(), 1)
  await retry.click()
  await page.getByText(/预审不能代替逐单仿真/).waitFor()
  const [run] = await api('simulations?workflowId=' + saved.id)
  assert.equal(sent.length, 2)
  assert.equal(sent[1].review.runId, run.id)
  assert.equal(sent[1].instruction, contracts.rewardBrief)
  assert.equal(sent[1].source, 'model')
})
