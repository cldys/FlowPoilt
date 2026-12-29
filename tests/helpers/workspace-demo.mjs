import assert from 'node:assert/strict'

// Only isolated test and recording workflows receive this synthetic history.
export async function saveRewardWithHistory(page) {
  const created = page.waitForResponse(
    (r) => r.url().endsWith('/api/workflows') && r.request().method() === 'POST',
  )
  await page.getByRole('button', { name: '保存并编排', exact: true }).click()
  const flow = await (await created).json()
  const startAt = '2026-12-16T10:00:00+08:00'
  const userId = 'U1'
  const initialState = { startAt, openingStock: 10, users: [{ userId, isMember: true }] }
  const first = { userId, eventId: 'E1', orderId: 'O1' }
  const second = { userId, eventId: 'E2', orderId: 'O2' }
  const purchase = { ...first, type: 'order.paid', occurredAt: startAt }
  const history = await page.request.post(new URL('/api/rehearsals/sets', page.url()).href, {
    headers: { 'X-FlowPilot': 'web' },
    data: {
      workflowId: flow.id,
      requestId: crypto.randomUUID(),
      sourceDefinition: flow.document.definition,
      name: '会员满额礼',
      brief: '',
      scenes: [
        {
          id: 'threshold',
          origin: '演示历史',
          name: '恰好满额',
          purpose: '核对会员恰好支付 100 元时的发券规则',
          angles: ['金额边界'],
          sample: {
            name: '恰好满额',
            initialState,
            events: [{ ...purchase, paidAmountFen: 10000 }],
          },
        },
        {
          id: 'repeat',
          origin: '演示历史',
          name: '次日复购',
          purpose: '核对同一会员跨日复购时是否重复领券',
          angles: ['重复领取'],
          sample: {
            name: '次日复购',
            initialState,
            events: [
              { ...purchase, paidAmountFen: 12000 },
              {
                ...second,
                type: 'order.paid',
                occurredAt: '2026-12-17T10:00:00+08:00',
                paidAmountFen: 12000,
              },
            ],
            expected: [
              { ...first, couponsFen: [2000], points: 0, sms: 0 },
              { ...second, couponsFen: [], points: 0, sms: 0 },
            ],
          },
        },
      ],
    },
  })
  assert.equal(history.status(), 201, await history.text())
}

// The recording and the offline delivery check follow the same operator journey.
export async function workspaceDemo(page, origin, password, show = async () => {}) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const label = (text) => page.getByText(text, { exact: true })
  const metrics = page.locator('.rhMetrics')
  const problems = metrics.filter({ hasText: /失败\s*2/ })
  const passed = metrics.filter({ hasText: /通过\s*2/ })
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
    '活动目标',
    '会员实付满 100 元领 20 元券，整个活动每人限领一次。',
  )
  await saveRewardWithHistory(page)

  const comparison = page.getByLabel('比较方式').last()
  await comparison.selectOption('gt')
  await show(comparison, '设置偏差', '把「大于等于」改成「大于」，刚好 100 元的订单会怎样？')
  await page.locator('.react-flow__node[data-id="coupon"]').click()
  const limit = page.getByLabel('限领规则')
  await limit.selectOption('day')
  await show(limit, '设置偏差', '再把限领改成每天一次。会员明天再来，还能领券吗？')
  await button('活动预演').click()
  await page.getByText(/在线生成不可用/).waitFor()
  assert.ok(await button('生成用例').isDisabled())
  assert.equal(await button('手动添加').count(), 0)
  await show(
    button('从历史场景选择'),
    '复用历史',
    '离线时可以复用历史场景。本次演示已准备好两种消费场景。',
  )
  await button('从历史场景选择').click()
  await button('使用这组场景').click()
  await button('编辑 恰好满额').click()
  const form = page.getByRole('dialog', { name: '编辑场景' })
  await form.getByLabel('设定预期').check()
  const amount = form.getByLabel('券面额（元）')
  await amount.fill('20')
  await show(amount, '恰好满额', '补上预期。会员恰好支付 100 元，应领一张 20 元券。')
  await button('保存场景').click()
  await form.waitFor({ state: 'hidden' })
  assert.equal(await button('手动添加').count(), 0)
  await show(button('次日复购'), '次日复购', '同一会员连续两天各付 120 元。只有第一笔应发券。')
  const selected = label('选中 2 个场景，共 3 笔事件')
  await selected.waitFor()
  await button('展开预演').click()
  await show(
    selected,
    '核对预期',
    '2 个场景共 3 笔事件。先核对谁该领券、谁不该领，再执行用例。',
  )
  await button('执行用例（2）').click()
  await problems.waitFor()
  await button('全部重新预演').waitFor()
  await page.locator('.rhResult').filter({ hasText: '漏发' }).waitFor()
  await page.locator('.rhResult').filter({ hasText: '多发' }).waitFor()
  await show(problems, '发现偏差', '刚满 100 元的会员漏领一张，次日再次达标的会员多领一张。')

  const threshold = page.locator('.rhResult').filter({ hasText: '恰好满额' })
  await threshold.getByRole('button', { name: '详情' }).click()
  const step = threshold.locator('.rhTrail .rhFault').filter({ hasText: '条件判断' })
  await step.waitFor()
  assert.match(await step.innerText(), /不满足.*100 元/s)
  await show(
    step,
    '查看详情',
    '实付 100 元没通过「大于 100 元」的判断。点亮的节点就是排查入口。',
  )
  await threshold.getByRole('button', { name: '收起' }).click()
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
  await show(passed, '整组通过', '两处偏差都已修复，两个场景都符合预期。')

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
  const reuse = page
    .locator('.rhLine')
    .filter({ hasText: '第 2 版 · 2 个场景' })
    .getByRole('button', { name: '使用这组场景' })
  await reuse.waitFor()
  await show(reuse, '复用场景', '下次修改流程，打开「历史场景」就能复用这组测试。')
  await reuse.click()
  await selected.waitFor()
  await button('展开预演').click()
  await show(selected, '核对历史场景', '场景和预期已恢复。可以原样复测，也可以补充新的易错点。')
  assert.deepEqual(writes, [])
}
