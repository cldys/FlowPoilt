import assert from 'node:assert/strict'

// The recording and the offline delivery check follow the same operator journey.
export async function workspaceDemo(page, origin, password, show = async () => {}) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const label = (text) => page.getByText(text, { exact: true })
  const problems = label('2 个偏差')
  const passed = label('6 / 6 个场景符合预期')
  await page.goto(origin)
  await page.locator('#email').fill('operator-a@flowpilot.test')
  await page.locator('#password').fill(password)
  await button('登录').click()
  const template = page.locator('.examples button').filter({ hasText: '会员满额礼' })
  await template.waitFor()
  assert.equal(await page.locator('.examples button').count(), 5)
  await show(template, '选择模板', '上线前，怎样发现漏发和重复发券？用「会员满额礼」试一次。')
  await template.click()
  await show(
    page.locator('#brief'),
    '核对原文',
    '会员实付满 100 元领 20 元券，整个活动每人限领一次。',
  )
  await button('保存并编排').click()

  const comparison = page.getByLabel('比较方式').last()
  await comparison.selectOption('gt')
  await show(comparison, '设置偏差', '把「大于等于」改成「大于」，刚好 100 元的订单会怎样？')
  await page.locator('.react-flow__node[data-id="coupon"]').click()
  const limit = page.getByLabel('限领规则')
  await limit.selectOption('day')
  await show(limit, '设置偏差', '再把限领改成每天一次。会员明天再来，还能领券吗？')
  await button('活动预演').click()
  await button('推荐 6').waitFor()
  assert.equal(await button('本地生成').getAttribute('aria-pressed'), 'true')
  await show(
    button('推荐 6'),
    '按规则生成',
    '按活动原文推荐数量和检查角度。这次在本地生成 6 个场景。',
  )
  await button('生成测试场景').click()
  const selected = label('选中 6 个场景，共 8 笔事件')
  await selected.waitFor()
  await button('展开预演').click()
  await show(
    selected,
    '核对预期',
    '6 个场景共 8 笔事件。先核对谁该领券、谁不该领，再开始预演。',
  )
  await button('开始预演').click()
  await problems.waitFor()
  await button('全部重新预演').waitFor()
  await label('4 / 6 个场景符合预期').waitFor()
  await show(problems, '发现偏差', '刚满 100 元的会员漏领一张，次日再次达标的会员多领一张。')

  await button('定位金额判断').click()
  assert.equal(await comparison.inputValue(), 'gt')
  await comparison.selectOption('gte')
  await show(comparison, '修正门槛', '从漏发记录定位金额判断，恢复「大于等于」100 元。')
  await button('定位限领规则').click()
  assert.equal(await limit.inputValue(), 'day')
  await limit.selectOption('campaign')
  await show(limit, '修正限领', '从多发记录定位发券节点，改回活动期间每人一次。')
  await show(
    button('全部重新预演'),
    '原样复测',
    '保留相同的输入和预期，用修正后的画布再跑整组场景。',
  )
  await button('全部重新预演').click()
  await passed.waitFor()
  await label('2 个已修复').waitFor()
  await button('展开预演').click()
  await show(passed, '整组通过', '两处偏差都已修复，原来的 6 个场景全部符合预期。')

  const writes = []
  page.on('request', (req) => {
    if (req.method() !== 'GET' && /\/(rehearsals|simulations)/.test(req.url()))
      writes.push(req.url())
  })
  await button('预演记录').click()
  await button('收起预演').click()
  const replay = button('回放')
  await replay.nth(1).waitFor()
  assert.equal(await replay.count(), 2)
  await show(
    replay.last(),
    '查看记录',
    '两轮预演各有一份报告。打开较早的一轮，查看当时的结果。',
  )
  await replay.last().click()
  await label('只读回放').waitFor()
  await problems.waitFor()
  await show(problems, '只读回放', '首轮保留两处偏差。回放只查看当时的结果，不会重新发券。')
  await button('历史场景').click()
  await button('使用这组场景').waitFor()
  await show(
    button('使用这组场景'),
    '复用场景',
    '下次修改流程，打开「历史场景」就能复用这组测试。',
  )
  await button('使用这组场景').click()
  await selected.waitFor()
  await button('展开预演').click()
  await show(selected, '核对历史场景', '场景和预期已恢复。可以原样复测，也可以补充新的易错点。')
  assert.deepEqual(writes, [])
}
