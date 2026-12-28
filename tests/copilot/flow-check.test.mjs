import assert from 'node:assert/strict'
import test from 'node:test'
import { contracts as c, lab, modelReplies } from './fixture.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const report = (page) => page.getByRole('region', { name: '流程检查报告' }).last()
const check = (page) => button(page, '检查流程').click()
const card = (page, id) => page.locator('.react-flow__node[data-id="' + id + '"]')

function campaign() {
  const doc = c.template('reward')
  doc.definition.nodes.find((n) => n.id === 'condition').config.when.rules[1].operator = 'gt'
  doc.definition.nodes.find((n) => n.id === 'coupon').config.limit = 'day'
  return doc
}
test('无模型仍可检查未保存的业务边界、定位和仿真，建议不算错误', async (t) => {
  const { draft, browser, api } = await lab(t)
  const saved = await draft(c.template('reward'), c.rewardBrief)
  const p = await browser(saved.id)
  assert.equal(await button(p, '校验').count(), 0)
  await button(p, '关闭助手').click()
  await p.getByLabel('比较方式').last().selectOption('gt')
  await card(p, 'coupon').click()
  await p.getByLabel('限领规则').selectOption('day')
  const assistant = button(p, '编排助手')
  assert.equal(await assistant.innerText(), '编排助手')
  await assistant.click()
  await p.setViewportSize({ width: 1024, height: 768 })
  await p.getByRole('separator', { name: '调整助手宽度' }).press('Home')
  await p.getByLabel('给助手的指令').fill('待发送')
  await check(p)
  const result = report(p)
  await result.getByText('基础检查通过').waitFor()
  assert.equal(await button(p, '回到底部').count(), 0, '检查报告的操作不被悬浮按钮遮挡')
  const text = await result.innerText()
  assert.match(text, /金额边界/)
  assert.match(text, /100 元/)
  assert.match(text, /跨日限领/)
  assert.match(text, /修复建议/)
  assert.ok(await button(p, '解释流程').isDisabled())
  assert.equal(await p.getByLabel('给助手的指令').inputValue(), '待发送')
  await button(result, '定位节点').first().click()
  await p.locator('.react-flow__node.selected[data-id="condition"]').waitFor()
  await button(result, '关联节点').first().click()
  await p.locator('.react-flow__node.selected[data-id="paid"]').waitFor()
  assert.ok(await result.isVisible())
  await button(result, '去仿真预检').click()
  await p.locator('.labTop').waitFor()
  assert.deepEqual(await api('ai/calls'), [])
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})

test('唯一游离结束节点可复用，多个候选只给建议，仿真可以返回检查', async (t) => {
  const { draft, browser } = await lab(t)
  const doc = c.template('reward')
  doc.definition.edges = doc.definition.edges.filter((e) => e.sourcePort !== 'no')
  const p = await browser((await draft(doc)).id)
  await button(p, '仿真预检').click()
  await button(p, '打开流程检查').click()
  const result = report(p)
  await result.getByText(/连接已有结束节点/).waitFor()
  await button(result, '预览修复').click()
  await button(result, '确认应用').click()
  assert.equal(await p.locator('.react-flow__node').count(), 6)
  await button(p, '撤销').click()
  doc.definition.nodes.push(c.createNode('end', 'otherEnd'))
  doc.layout.otherEnd = { x: 400, y: 400 }
  const next = await browser((await draft(doc)).id)
  await check(next)
  await report(next)
    .getByText(/请连接「否」出口/)
    .waitFor()
  assert.equal(await button(report(next), '预览修复').count(), 0)
})

test('多项风险优先展示前五条，可分批查看更多并保留定位', async (t) => {
  const { draft, browser } = await lab(t)
  const doc = c.template('reward')
  const condition = doc.definition.nodes.find((n) => n.type === 'condition')
  const rule = condition.config.when.rules[1]
  condition.config.when.rules = Array.from({ length: 7 }, (_, i) => ({
    ...rule,
    operator: 'gt',
    value: 10000 + i * 100,
  }))
  const p = await browser((await draft(doc)).id)
  await check(p)
  const result = report(p)
  await result.getByText('7 项风险').waitFor()
  assert.equal(await button(result, '定位节点').count(), 5)
  await result.getByRole('button', { name: /查看更多/ }).click()
  assert.equal(await button(result, '定位节点').count(), 7)
  assert.match(await result.innerText(), /106 元/)
})

test('缺口支持只读预览、取消、整批确认和撤销，报告随修改失效', async (t) => {
  const { draft, browser, api } = await lab(t)
  const doc = c.template('reward')
  doc.definition.edges = doc.definition.edges.filter((e) => e.sourcePort !== 'no')
  doc.definition.nodes = doc.definition.nodes.filter((n) => n.id !== 'excluded')
  delete doc.layout.excluded
  const saved = await draft(doc)
  const p = await browser(saved.id)
  const assistant = button(p, '编排助手')
  assert.match(await assistant.innerText(), /1/)
  await check(p)
  const result = report(p)
  await result.getByText(/请连接「否」出口/).waitFor()
  await button(result, '预览修复').click()
  const preview = p.getByRole('group', { name: '提案预览' })
  await preview.waitFor()
  assert.ok(await button(p, '检查流程').isDisabled())
  assert.equal(await p.locator('.editor').getAttribute('data-dirty'), 'false')
  await button(result, '取消预览').click()
  assert.equal(await p.locator('.react-flow__node').count(), 5)
  await button(result, '预览修复').click()
  await button(result, '确认应用').click()
  await result.getByText(/检查结果已失效/).waitFor()
  assert.equal(await p.locator('.react-flow__node').count(), 6)
  assert.equal(await assistant.innerText(), '编排助手')
  await button(result, '重新检查').click()
  await report(p).getByText('基础检查通过').waitFor()
  await button(p, '撤销').click()
  await report(p)
    .getByText(/检查结果已失效/)
    .waitFor()
  assert.equal(await p.locator('.react-flow__node').count(), 5)
  assert.match(await assistant.innerText(), /1/)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})

test('服务失败可复查，过期响应不冒充新画布且不自动补连孤立节点', async (t) => {
  const { draft, browser } = await lab(t)
  const p = await browser((await draft()).id)
  await p.route('**/validate', (r) => r.abort(), { times: 1 })
  await check(p)
  const result = report(p)
  await result.getByText(/服务校验未完成/).waitFor()
  assert.doesNotMatch(await result.innerText(), /通过/)
  const pending = Promise.withResolvers()
  await p.route(
    '**/validate',
    (r) => {
      pending.resolve(r)
    },
    { times: 1 },
  )
  await button(result, '重新检查').click()
  const r = await pending.promise
  await button(p, '流程结束').click()
  await r.continue()
  await result.getByText(/检查结果已失效/).waitFor()
  assert.doesNotMatch(await result.innerText(), /基础检查通过/)
  await button(result, '重新检查').click()
  await report(p)
    .getByText(/无法到达/)
    .waitFor()
  assert.equal(await button(result, '预览修复').count(), 0)
})
test('保存字段不合法直接打开检查报告，调整后可复查', async (t) => {
  const { draft, browser } = await lab(t)
  const p = await browser((await draft()).id)
  await card(p, 'coupon').click()
  await p.getByLabel('优惠券模板').fill(' ')
  await button(p, '保存').click()
  const result = report(p)
  await result.getByText('优惠券模板不符合要求').waitFor()
  assert.match(await result.innerText(), /保存/)
  await button(result, '修改配置').first().click()
  await p.getByLabel('优惠券模板').fill('新客券')
  await button(p, '编排助手').click()
  await button(result, '重新检查').click()
  await report(p).getByText('基础检查通过').waitFor()
})

test('由报告主动核对活动原文并预览两项业务修复，保留原输入', async (t) => {
  const { draft, browser, gateway, api } = await lab(t)
  await modelReplies(
    gateway,
    JSON.stringify({
      findings: [
        { nodeId: 'condition', field: 'operator' },
        { nodeId: 'coupon', field: 'limit' },
      ],
    }),
  )
  const saved = await draft(campaign(), c.rewardBrief)
  const p = await browser(saved.id)
  const input = p.getByLabel('给助手的指令')
  await input.fill('待发送的问题')
  await check(p)
  const result = report(p)
  await button(result, '对照原文预审').click()
  assert.deepEqual(await api('ai/calls'), [])
  assert.equal(await input.inputValue(), c.rewardBrief)
  await button(p, '开始预审').click()
  await button(p, '确认应用').waitFor()
  assert.equal(await p.getByRole('rowheader').count(), 2)
  assert.equal(await input.inputValue(), '待发送的问题')
  await button(p, '确认应用').click()
  await result.getByText(/检查结果已失效/).waitFor()
  await check(p)
  await report(p).getByText('基础检查通过').waitFor()
  assert.doesNotMatch(await report(p).innerText(), /跨日限领/)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})
