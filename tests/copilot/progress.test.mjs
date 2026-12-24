import assert from 'node:assert/strict'
import test from 'node:test'
import { contracts, lab, send } from './fixture.mjs'

test('编排进度跟随真实步骤，确认前不改画布，结束后标明调用来源', async (t) => {
  const { draft, browser, gateway, api } = await lab(t)
  const saved = await draft(contracts.template('welcome'))
  const waiting = Promise.withResolvers()
  let calls = 0
  await gateway(async (_, frame) => {
    const amount = ++calls === 2 ? 9900 : 10000
    await waiting.promise
    const args = JSON.stringify({ edit: { kind: 'face', couponFen: amount } })
    frame({
      choices: [
        {
          delta: { tool_calls: [{ index: 0, function: { name: 'propose', arguments: args } }] },
          finish_reason: 'tool_calls',
        },
      ],
    })
  })
  const page = await browser(saved.id)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const turn = page.locator('.aiLog article').last()
  const step = turn.locator('[aria-current="step"]')
  const instruction = '只把优惠券面额改为 100 元'
  try {
    await button('切换到模型').click()
    await send(page, instruction)
    await step.filter({ hasText: '等待模型生成建议' }).waitFor()
    assert.match(await turn.innerText(), /读取当前草稿/)
    assert.equal(await turn.locator('details').count(), 0)
  } finally {
    waiting.resolve()
  }
  await button('确认应用').waitFor()
  assert.equal(await step.count(), 0)
  assert.match(await turn.innerText(), /待确认/)
  assert.match(await turn.innerText(), /lab-fixed/)
  assert.equal(await page.locator('.editor').getAttribute('data-dirty'), 'false')
  await button('确认应用').click()
  await turn.getByText(/已应用到画布/).waitFor()
  assert.doesNotMatch(await turn.innerText(), /待确认/)
  await button('撤销').click()
  await send(page, instruction)
  await turn.locator('.aiWarning').waitFor()
  assert.match(await turn.innerText(), /lab-fixed/)
  assert.doesNotMatch(await turn.innerText(), /请检查模型连接/)
  assert.equal(await step.count(), 0)
  assert.equal(await turn.locator('.aiProposal').count(), 0)
  await send(page, '直接审批并发布我的草稿')
  await turn.getByText('未调用模型', { exact: true }).waitFor()
  assert.doesNotMatch(await turn.innerText(), /lab-fixed/)
  assert.equal(calls, 2)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})

test('停止后清除进行中提示，预置建议可拒绝且不产生调用', async (t) => {
  const { draft, browser, api } = await lab(t)
  const page = await browser((await draft()).id)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const turn = page.locator('.aiLog article').last()
  await send(page, '检查画布')
  await button('停止').click()
  await turn.getByText('已停止，未修改画布。').waitFor()
  assert.equal(await turn.locator('[aria-current="step"]').count(), 0)
  await send(page, '只把金额门槛调到 150 元')
  await button('拒绝').waitFor()
  assert.match(await turn.innerText(), /待确认/)
  await button('拒绝').click()
  await turn.getByText(/已拒绝，未修改画布/).waitFor()
  assert.doesNotMatch(await turn.innerText(), /待确认/)
  assert.deepEqual(await api('ai/calls'), [])
})

test('PC 上长篇预审完成后从结果开头阅读，可展开查看核对阶段', async (t) => {
  const { draft, browser, gateway } = await lab(t)
  const saved = await draft(contracts.template('welcome'), '用户注册后 72 小时核对支付情况。')
  const waiting = Promise.withResolvers()
  await gateway(async (_, frame) => {
    await waiting.promise
    const content = JSON.stringify({
      summary: '规则存在待确认的细节。',
      differences: [],
      questions: Array.from({ length: 8 }, (_, i) =>
        '请确认活动适用范围及积分标准。'.repeat(i + 2),
      ),
      updates: [],
    })
    frame({ choices: [{ delta: { content }, finish_reason: 'stop' }] })
  })
  const page = await browser(saved.id)
  await page.setViewportSize({ width: 1280, height: 720 })
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('规则预审').click()
  await button('切换到模型').click()
  await button('开始预审').click()
  const log = page.getByRole('log')
  try {
    await log.locator('[aria-current="step"]').filter({ hasText: '等待模型预审' }).waitFor()
  } finally {
    waiting.resolve()
  }
  const summary = log.locator('.aiTrace summary')
  await summary.waitFor()
  assert.equal(await log.locator('[aria-current="step"]').count(), 0)
  assert.ok(await log.evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.ok((await summary.boundingBox()).y >= (await log.boundingBox()).y)
  await summary.click()
  await log.getByText('校验预审结果', { exact: true }).waitFor()
})
