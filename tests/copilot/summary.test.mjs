import assert from 'node:assert/strict'
import test from 'node:test'
import { contracts as c, lab, send } from './fixture.mjs'

function modelProposal(gateway, ...edits) {
  return gateway((_, frame) => {
    const args = JSON.stringify({ edit: edits.shift() })
    const delta = { tool_calls: [{ index: 0, function: { name: 'propose', arguments: args } }] }
    frame({ choices: [{ delta, finish_reason: 'tool_calls' }] })
  })
}

test('新建提案直接展示触发、条件和权益，明细可核对节点与连线', async (t) => {
  const { draft, browser } = await lab(t)
  const page = await browser((await draft(c.emptyDocument())).id)
  await send(page, c.rewardBrief)
  const card = page.locator('.aiProposal')
  const text = await card.innerText()
  assert.match(text, /订单支付成功/)
  assert.match(text, /参与条件/)
  assert.match(text, /是否会员 = 是 且 实付金额 ≥ 100 元/)
  assert.match(text, /20 元/)
  assert.match(text, /活动期间每人一次/)
  assert.match(text, /6 个节点.*5 条连线/)
  assert.doesNotMatch(text, /paid|coupon|condition|发券完成/)
  await card.locator('summary').click()
  assert.match(await card.innerText(), /发券完成/)
  assert.equal(await card.locator('details button:enabled').count(), 6)
})

test('沿连续达标分支归纳发券条件，调整后只显示门槛和面额', async (t) => {
  const { draft, browser, gateway } = await lab(t)
  const { definition } = c.template('reward')
  const { nodes, edges } = definition
  const condition = nodes.find((n) => n.type === 'condition')
  const threshold = condition.config.when.rules.pop()
  nodes.push(
    {
      type: 'condition',
      id: 'checkAmount',
      config: { when: { logic: 'and', rules: [threshold] } },
    },
    { type: 'end', id: 'under', config: { reason: '实付未达标' } },
  )
  edges.find((e) => e.target === 'coupon').source = 'checkAmount'
  edges.push(
    { source: condition.id, sourcePort: 'yes', target: 'checkAmount' },
    { source: 'checkAmount', sourcePort: 'no', target: 'under' },
  )
  await modelProposal(
    gateway,
    { kind: 'create', definition },
    {
      kind: 'configure',
      updates: [
        {
          nodeId: 'checkAmount',
          field: 'when.rules.0.value',
          value: 15000,
          reason: '调整消费门槛',
        },
        { nodeId: 'coupon', field: 'amountFen', value: 3000, reason: '调整优惠券面额' },
      ],
    },
  )
  const page = await browser((await draft(c.emptyDocument())).id)
  await page.getByRole('button', { name: '切换到模型' }).click()
  await send(page, c.rewardBrief)
  const text = await page.locator('.aiProposal').innerText()
  assert.match(text, /参与条件.*全部满足.*是否会员 = 是.*实付金额 ≥ 100 元/s)
  assert.match(text, /发放权益.*20 元.*领取限制.*活动期间每人一次/s)
  assert.doesNotMatch(text, /进入判断/)
  await page.getByRole('button', { name: '确认应用' }).click()
  await page.getByText(/已应用到画布/).waitFor()
  await send(page, '把 checkAmount 的实付门槛改为 150 元，把券面额改为 30 元')
  const changes = page.getByRole('table', { name: '配置变更' })
  await changes.waitFor()
  assert.match(await changes.innerText(), /实付门槛（2）.*100 元.*150 元/)
  assert.match(await changes.innerText(), /券面额.*20 元.*30 元/)
  assert.doesNotMatch(await changes.innerText(), /条件判断 ·|发放优惠券 ·/)
})

test('修改只对照变化项，明确区分原配置和新配置', async (t) => {
  const { draft, browser } = await lab(t)
  const page = await browser((await draft()).id)
  await send(page, '只把金额门槛调到 150 元')
  const card = page.locator('.aiProposal')
  assert.match(await card.innerText(), /修改前.*修改后/)
  const cells = card.getByRole('row').filter({ hasText: '实付门槛' }).getByRole('cell')
  assert.deepEqual(await cells.allInnerTexts(), ['100 元', '150 元'])
  assert.doesNotMatch(await card.innerText(), /券面额|限领/)
})

test('模型提案按真实分支解释奖励，保留嵌套关系及小数金额', async (t) => {
  const { draft, browser, gateway } = await lab(t)
  const { definition } = c.template('reward')
  const when = definition.nodes.find((n) => n.type === 'condition').config.when
  when.rules[1] = {
    logic: 'or',
    rules: [
      { field: 'paid.paidAmountFen', operator: 'gt', value: 2599 },
      { field: 'user.level', operator: 'gte', value: 3 },
    ],
  }
  for (const edge of definition.edges)
    if (edge.source === 'condition') edge.sourcePort = edge.sourcePort === 'yes' ? 'no' : 'yes'
  definition.nodes.reverse()
  await modelProposal(gateway, { kind: 'create', definition })
  const page = await browser((await draft(c.emptyDocument())).id)
  await page.getByRole('button', { name: '切换到模型' }).click()
  await send(
    page,
    '订单支付后，会员且满足实付超过 25.99 元或等级达到 3 则结束，否则发 20 元券，每人活动期间一次。',
  )
  const text = await page.locator('.aiProposal').innerText()
  assert.match(text, /是否会员 = 是 且 （实付金额 > 25\.99 元 或 会员等级 ≥ 3）/)
  assert.match(text, /满足时\s*流程结束\s*不满足时\s*发放.*20 元/)
  assert.doesNotMatch(text, /condition|coupon|paid|excluded/)
  const details = page.locator('.aiProposal details')
  await details.locator('summary').click()
  assert.match(await details.locator('li').first().innerText(), /订单支付成功.*第 2 步/s)
  assert.match(await details.locator('li').nth(2).innerText(), /是 → 第 4 步.*否 → 第 5 步/)
})

test('模型更换判断字段时显示业务含义和实际计量单位', async (t) => {
  const { draft, browser, gateway } = await lab(t)
  const doc = c.template('reward')
  const when = doc.definition.nodes.find((n) => n.type === 'condition').config.when
  Object.assign(when.rules[1], { field: 'user.level', value: 3 })
  const change = (field, value) => ({
    nodeId: 'condition',
    field,
    value,
    reason: '改用累计消费判断',
  })
  await modelProposal(gateway, {
    kind: 'configure',
    updates: [
      change('when.rules.1.field', 'user.totalFen'),
      change('when.rules.1.value', 15000),
    ],
  })
  const page = await browser((await draft(doc)).id)
  await page.getByRole('button', { name: '切换到模型' }).click()
  await send(page, '把会员的等级判断字段改用累计消费，累计消费阈值设为150元')
  const card = page.locator('.aiProposal')
  assert.doesNotMatch(await card.innerText(), /user\.(level|totalFen)/)
  const rows = card.getByRole('row')
  assert.deepEqual(await rows.nth(1).getByRole('cell').allInnerTexts(), [
    '会员等级',
    '累计消费',
  ])
  assert.deepEqual(await rows.nth(3).getByRole('cell').allInnerTexts(), ['3', '150 元'])
})

test('同类发券节点的变更可区分，编号跟随分支顺序', async (t) => {
  const { draft, browser, gateway } = await lab(t)
  const doc = c.template('levels')
  doc.definition.nodes.reverse()
  await modelProposal(gateway, {
    kind: 'configure',
    updates: [
      { nodeId: 'standard', field: 'amountFen', value: 6600, reason: '调整中档奖励' },
      { nodeId: 'premium', field: 'amountFen', value: 12000, reason: '调整高档奖励' },
    ],
  })
  const page = await browser((await draft(doc)).id)
  await page.getByRole('button', { name: '切换到模型' }).click()
  await send(page, '把 standard 的券面额改为 66 元，把 premium 的券面额改为 120 元')
  const card = page.locator('.aiProposal')
  assert.match(await card.innerText(), /券面额（2）.*50 元.*66 元/)
  assert.match(await card.innerText(), /券面额（1）.*100 元.*120 元/)
})
