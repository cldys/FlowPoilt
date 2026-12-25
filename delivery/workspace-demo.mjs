import assert from 'node:assert/strict'

// The recording and the offline delivery check follow the same operator journey.
export async function workspaceDemo(page, origin, password, show = async () => {}) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const order = (id) => page.locator('button.labRow').filter({ hasText: id })
  const status = page.locator('.labStatus')
  const score = (n) => status.getByText(n + ' / 5 笔符合预期', { exact: true }).waitFor()
  await page.goto(origin)
  await page.locator('#email').fill('operator-a@flowpilot.test')
  await page.locator('#password').fill(password)
  await button('登录').click()
  const template = page.locator('.examples button').filter({ hasText: '会员满额礼' })
  await template.waitFor()
  assert.equal(await page.locator('.examples button').count(), 5)
  await show(template, '选择模板', '同样发出两张券，怎么判断有没有发错人？')
  await template.click()
  await show(
    page.locator('#brief'),
    '核对原文',
    '会员实付满 100 元领 20 元券，整个活动每人限领一次。',
  )
  await button('保存并编排').click()

  const comparison = page.getByLabel('比较方式').last()
  await comparison.selectOption('gt')
  await show(
    comparison,
    '设置偏差',
    '第一处改动把「大于等于」改成「大于」，刚好 100 元的订单会怎样？',
  )
  await page.locator('.react-flow__node[data-id="coupon"]').click()
  const limit = page.getByLabel('限领规则')
  await limit.selectOption('day')
  await show(limit, '设置偏差', '第二处改动让限领每天重置，同一会员次日又可以领券。')
  await button('仿真预检').click()
  await show(order('O03'), '仿真预检', '用五笔订单核对会员资格、实付金额和跨日复购。')
  await button('确认并运行').click()
  await score(3)
  assert.match(await status.innerText(), /剩余 8 张/)
  assert.match(await order('O03').innerText(), /漏发/)
  assert.match(await order('O05').innerText(), /多发/)
  await show(status, '逐单对账', '发出两张券，库存还剩八张。但有两笔订单不符合预期。')
  await order('O03').click()
  assert.equal(await comparison.inputValue(), 'gt')
  await show(order('O03'), '定位漏发', 'O03 刚好实付 100 元，被金额条件排除。')
  await order('O05').click()
  assert.equal(await limit.inputValue(), 'day')
  await show(
    order('O05'),
    '定位多发',
    'O05 是 U04 次日的订单。每天重置限领，让同一个人领了两张。',
  )

  await button('AI 预审本轮').click()
  await show(
    page.getByLabel('给助手的指令'),
    '规则预审',
    '对照原文检查本轮报告。离线演示使用预置建议。',
  )
  await button('开始预审').click()
  const changes = page.locator('.aiProposal').last()
  await button('确认应用').waitFor()
  assert.match(await changes.innerText(), /O03/)
  assert.match(await changes.innerText(), /O05/)
  await show(changes, '人工确认', '确认两处修正，恢复满额可领和活动期间限领一次。')
  await button('确认应用').click()
  await changes.getByRole('status').waitFor()
  await score(3)
  await show(button('按当前画布重跑'), '复测', '应用建议只改变画布。用相同的五笔订单重新验证。')
  await button('按当前画布重跑').click()
  await score(5)
  assert.match(await status.innerText(), /剩余 8 张/)
  assert.match(await status.innerText(), /上轮 3 \/ 5/)
  await show(status, '复测通过', '仍发出两张券，这次 O03 和 O04 各领一张，五笔全部符合预期。')

  const history = page.getByLabel('历史报告')
  await history.locator('option').nth(2).waitFor({ state: 'attached' })
  const writes = []
  page.on('request', (req) => {
    if (req.method() !== 'GET' && req.url().includes('/simulations')) writes.push(req.url())
  })
  await history.selectOption({ index: 2 })
  await status.getByText('只读回放').waitFor()
  await score(3)
  await order('O03').click()
  assert.match(await page.locator('.labDetails pre').first().innerText(), /"gt"/)
  await show(order('O03'), '只读回放', '首轮报告仍保留当时的金额判断，可以回看漏发原因。')
  await history.selectOption({ index: 1 })
  await score(5)
  assert.deepEqual(writes, [])
  await show(status, '回到复测', '从 3 / 5 到 5 / 5，逐笔核对才看得到总数掩盖的问题。')
}
