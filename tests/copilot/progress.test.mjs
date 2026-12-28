import assert from 'node:assert/strict'
import test from 'node:test'
import { contracts, lab, modelReplies, raiseThreshold, send } from './fixture.mjs'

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

test('拒绝模型提案后清除待确认提示，保持画布不变', async (t) => {
  const { draft, browser, gateway, api } = await lab(t)
  const saved = await draft()
  await modelReplies(gateway, raiseThreshold)
  const page = await browser(saved.id)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const turn = page.locator('.aiLog article').last()
  await send(page, '只把金额门槛调到 150 元')
  await button('拒绝').waitFor()
  assert.match(await turn.innerText(), /待确认/)
  await button('拒绝').click()
  await turn.getByText(/已拒绝，未修改画布/).waitFor()
  assert.doesNotMatch(await turn.innerText(), /待确认/)
  assert.equal(await page.locator('.editor').getAttribute('data-dirty'), 'false')
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})

test('PC 统一检查报告较长时，从报告开头阅读 AI 审核结果，操作可见且无需横向滚动', async (t) => {
  const { draft, browser, gateway } = await lab(t)
  const saved = await draft()
  const findings = Array.from({ length: 6 }, (_, i) => ({
    level: 'risk',
    nodeId: 'coupon',
    title: '发券风险 ' + (i + 1),
    impact: '活动库存不足时，满足门槛的会员可能无法领取优惠券。',
    advice: '核实参与人数和已用库存，仿真检查库存耗尽时的发券结果。',
  }))
  await modelReplies(gateway, JSON.stringify({ findings }))
  const page = await browser(saved.id)
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.getByRole('button', { name: '检查流程', exact: true }).click()
  const log = page.getByRole('log')
  const report = log.getByRole('region', { name: '流程检查报告' })
  await report.getByText('发券风险 1', { exact: true }).waitFor()
  assert.match(await report.innerText(), /AI 审核完成/)
  assert.ok(
    await log.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight,
    ),
  )
  const header = await report.getByText('基础检查通过').boundingBox()
  const view = await log.boundingBox()
  assert.ok(header.y >= view.y && header.y + header.height <= view.y + view.height)
  await report.getByRole('button', { name: /查看更多/ }).click()
  await report.getByText('发券风险 6', { exact: true }).waitFor()
})
