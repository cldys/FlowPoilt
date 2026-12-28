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
  await button(result, '去活动预演').click()
  await p.locator('.labTop').waitFor()
  assert.deepEqual(await api('ai/calls'), [])
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})

test('唯一游离结束节点可复用，多个候选只给建议，仿真可以返回检查', async (t) => {
  const { draft, browser } = await lab(t)
  const doc = c.template('reward')
  doc.definition.edges = doc.definition.edges.filter((e) => e.sourcePort !== 'no')
  const p = await browser((await draft(doc)).id)
  await button(p, '活动预演').click()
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

const finding = {
  nodeId: 'coupon',
  relatedId: 'condition',
  level: 'risk',
  title: '高频用户可能消耗过多库存',
  impact: '连续达标会占用后续用户的名额。',
  advice: '核对活动预算与库存，复测连续多日达标。',
}
const reply = (findings) => JSON.stringify({ findings })

test('一次检查汇总当前未保存画布与 AI 发现，保留输入，定位节点且没有预审或提案', async (t) => {
  const { draft, browser, gateway, api } = await lab(t)
  const requests = []
  await gateway((body, frame) => {
    requests.push(body)
    frame({
      choices: [
        {
          delta: {
            content: reply([
              finding,
              finding,
              { ...finding, relatedId: 'paid' },
              {
                nodeId: 'condition',
                level: 'suggestion',
                title: '补测非会员路径',
                impact: '仅测试会员无法确认未达标路径。',
                advice: '增加非会员大额支付用例。',
              },
            ]),
          },
          finish_reason: 'stop',
        },
      ],
    })
  })
  const saved = await draft(c.template('reward'), '不应发送的规则原文')
  const p = await browser(saved.id)
  await button(p, '关闭助手').click()
  await card(p, 'coupon').click()
  await p.getByLabel('限领规则').selectOption('day')
  await button(p, '编排助手').click()
  const input = p.getByLabel('给助手的指令')
  await input.fill('待发送的问题')
  await check(p)
  const result = report(p)
  await result.getByText('基础检查通过').waitFor()
  assert.equal(await p.getByRole('button', { name: /预审/ }).count(), 0)
  await result.getByText(/AI 审核完成/).waitFor()
  const text = await result.innerText()
  assert.match(text, /跨日限领/)
  assert.match(text, /3 项风险/)
  assert.match(text, /补测非会员路径/)
  const items = result.locator('.finding').filter({ hasText: finding.title })
  assert.equal(await items.count(), 2)
  const item = items.first()
  assert.match(await item.innerText(), /AI/)
  assert.ok((await item.innerText()).includes(finding.advice))
  await button(item, '定位节点').click()
  await p.locator('.react-flow__node.selected[data-id="coupon"]').waitFor()
  await button(item, '关联节点').click()
  await p.locator('.react-flow__node.selected[data-id="condition"]').waitFor()
  await button(items.last(), '关联节点').click()
  await p.locator('.react-flow__node.selected[data-id="paid"]').waitFor()
  assert.equal(await input.inputValue(), '待发送的问题')
  assert.equal(await button(p, '确认应用').count(), 0)
  assert.equal(requests.length, 1)
  assert.doesNotMatch(JSON.stringify(requests), /不应发送的规则原文|待发送的问题/)
  const { definition } = JSON.parse(requests[0].messages.at(-1).content)
  assert.equal(definition.nodes.find((n) => n.id === 'coupon').config.limit, 'day')
  assert.deepEqual(await api('workflows/' + saved.id), saved)
  await button(result, '去活动预演').click()
  await p.locator('.labTop').waitFor()
  await p.locator('.rhSetup').getByRole('button', { name: '定位订单支付成功' }).click()
  await p.locator('.react-flow__node.selected[data-id="paid"]').waitFor()
  assert.equal(await input.inputValue(), '待发送的问题')
})

test('审核格式无效仍可仿真和复查，未发现风险也不声称仿真通过', async (t) => {
  const { draft, browser, gateway, api } = await lab(t)
  await modelReplies(gateway, reply([{ ...finding, nodeId: 'missing' }]), reply([]))
  const p = await browser((await draft(campaign())).id)
  await check(p)
  const result = report(p)
  await result.getByText(/AI 审核未完成/).waitFor()
  assert.match(await result.innerText(), /跨日限领/)
  assert.doesNotMatch(await result.innerText(), /高频用户|AI 审核完成/)
  assert.ok(await button(result, '去活动预演').isEnabled())
  await button(result, '重新检查').click()
  await result.getByText(/AI 审核完成.*未发现新增/).waitFor()
  assert.doesNotMatch(await result.innerText(), /仿真通过/)
  assert.equal((await api('ai/calls')).length, 2)
})

test('会话延迟时先展示本地结果，审核期间防重，编辑后丢弃过时发现且无效画布不外发', async (t) => {
  const { draft, browser, gateway } = await lab(t)
  let calls = 0
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  await gateway(async (_, frame) => {
    calls++
    started.resolve()
    await release.promise
    frame({ choices: [{ delta: { content: reply([finding]) }, finish_reason: 'stop' }] })
  })
  const p = await browser(null, 'operator', 'workflows/' + (await draft(campaign())).id)
  const session = Promise.withResolvers()
  await p.route(
    '**/ai/sessions',
    (route) => {
      session.resolve(route)
    },
    { times: 1 },
  )
  await button(p, '编排助手').click()
  try {
    await check(p)
    const result = report(p)
    await result.getByText(/跨日限领/).waitFor()
    await (await session.promise).continue()
    await result.getByText(/正在进行 AI 审核/).waitFor()
    await started.promise
    assert.ok(await button(p, '检查流程').isDisabled())
    await button(p, '流程结束').click()
    await result.getByText(/检查结果已失效/).waitFor()
    release.resolve()
    await button(result, '重新检查').click()
    await result.getByText(/无法到达/).waitFor()
    assert.doesNotMatch(await result.innerText(), /高频用户|基础检查通过/)
    assert.equal(calls, 1)
  } finally {
    release.resolve()
  }
})
