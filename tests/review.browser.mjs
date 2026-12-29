import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, contracts as c } from './copilot/fixture.mjs'
import { controlledOnline, candidate } from './preflight-fixture.mjs'

test('PC 生成即有输入和预期，执行后对照每条结果，展开问题用例定位和复测', async (t) => {
  const calls = controlledOnline(t, (ctx) => ({
    scenes: [candidate(ctx, 11000), candidate(ctx, 9901)],
  }))
  const { draft, browser, db } = await lab(t, {
    modelGateway: { provider: 'deepseek', model: 'deepseek-flash' },
  })
  const doc = c.template('reward')
  doc.definition.nodes.find((n) => n.id === 'condition').config.when.rules[1].value = 9900
  const flow = await draft(doc, '')
  const page = await browser(flow.id, 'operator', 'workflows/' + flow.id)
  page.setDefaultTimeout(5000)
  await page.setViewportSize({ width: 1280, height: 800 })
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const panel = page.locator('.lab')
  const cases = panel.locator('.rhResult')
  await click('活动预演')
  await click('自定义')
  await page.getByLabel('自定义数量').fill('2')
  await click('生成用例')
  await button('执行用例（2）').waitFor()
  const list = panel.locator('.rhScenes')
  await list.getByRole('columnheader', { name: '输入' }).waitFor()
  await list.getByRole('columnheader', { name: '预期结果' }).waitFor()
  assert.equal(await button('详情', list).count(), 2)
  const first = list.getByRole('row').filter({ hasText: '会员支付 110 元' })
  assert.match(await first.innerText(), /支付 110 元.*20 元券/s)
  await button('详情', first).press('Enter')
  await list
    .locator('.rhSceneDetail')
    .getByText(/O1.*预期 20 元券/)
    .waitFor()
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
  await page.locator('.react-flow__node[data-id="condition"]').click()
  await page.getByLabel('判断值').last().fill('100')
  await click('执行用例（2）')
  await panel.getByText('通过 1', { exact: true }).waitFor()
  await panel.getByText('失败 1', { exact: true }).waitFor()
  assert.equal(await button('详情', panel).count(), 2)
  assert.equal(await button('去确认').count(), 0)
  assert.equal(await button('查看流程覆盖').count(), 0)
  await panel.getByText('实际结果', { exact: true }).waitFor()
  await panel.getByText('执行结果', { exact: true }).waitFor()
  const success = cases.filter({ hasText: '会员支付 110 元' })
  assert.match(await success.innerText(), /20 元券.*20 元券.*通过/s)
  await button('详情', success).click()
  await success.getByText(/节点轨迹/).waitFor()
  await button('收起', success).click()
  const last = cases.filter({ hasText: '会员支付 99.01 元' })
  await button('详情', last).press('Enter')
  const fault = last.locator('.rhTrail .rhFault')
  await fault.waitFor()
  assert.ok(
    await fault.evaluate(async (el) => {
      await new Promise(requestAnimationFrame)
      return (
        el.getBoundingClientRect().top + 32 <=
        el.closest('.rhScroll').getBoundingClientRect().bottom
      )
    }),
    '展开靠下的用例后应直接看到问题节点',
  )
  assert.match(await panel.locator('.rhMetrics').innerText(), /通过仅表示与用例预期一致/)
  await click('失败')
  assert.equal(await cases.count(), 1)
  assert.match(await cases.innerText(), /支付 99.01 元.*20 元券.*不发放.*失败.*漏发/s)
  await button('详情', cases).press('Enter')
  await cases.getByText(/节点轨迹/).waitFor()
  assert.match(await cases.locator('.rhTrail').innerText(), /条件判断.*不满足.*实付.*100 元/s)
  await cases.getByText(/预期结束节点.*issued/).waitFor()
  await cases.getByText(/结束分支不符.*excluded/).waitFor()
  await button('收起', cases).click()
  assert.equal(await cases.count(), 1)
  assert.equal((await db.query('SELECT id FROM rehearsal_runs')).length, 1)
  assert.ok(await panel.locator('.rhScroll').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await click('定位金额判断')
  await page.getByLabel('判断值').last().fill('99')
  await click('全部重新预演')
  await panel.getByText('通过 2', { exact: true }).waitFor()
  assert.equal(calls.length, 1)
  assert.deepEqual(await db.query('SELECT * FROM demo_actions'), [])
})

function doubleOrder(ctx, midnight) {
  const scene = candidate(ctx, 10001)
  const { events, expected } = scene.sample
  const second = { eventId: 'E2', orderId: 'O2' }
  scene.sample.name = midnight ? '跨零点两次均达标' : '短间隔两次均达标'
  if (midnight) events[0].occurredAt = '2026-12-16T23:59:00+08:00'
  events.push({
    ...events[0],
    ...second,
    occurredAt: midnight ? '2026-12-17T00:01:00+08:00' : '2026-12-16T08:01:00+08:00',
  })
  expected.push({ ...expected[0], ...second })
  return scene
}

test('活动限领一次，生成时纠正同日和跨日复购的 AI 预期，二次拦截通过', async (t) => {
  controlledOnline(t, (ctx) => ({ scenes: [doubleOrder(ctx, false), doubleOrder(ctx, true)] }))
  const { draft, browser } = await lab(t, {
    modelGateway: { provider: 'deepseek', model: 'deepseek-flash' },
  })
  const flow = await draft()
  const page = await browser(flow.id, 'operator', 'workflows/' + flow.id)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await click('活动预演')
  await click('自定义')
  await page.getByLabel('自定义数量').fill('2')
  await click('生成用例')
  await page.getByRole('button', { name: '执行用例（2）' }).waitFor()
  for (const name of ['短间隔两次均达标', '跨零点两次均达标']) {
    const row = page.locator('.rhScenes tr').filter({ hasText: name })
    assert.match(await row.innerText(), /O1 · 20 元券.*O2 · 不发放 · 已领取.*流程规则/s)
  }
  await page.getByRole('button', { name: '详情', exact: true }).first().click()
  assert.match(await page.locator('.rhSceneDetail').innerText(), /O2.*预期 不发放 · 已领取/s)
  await click('执行用例（2）')
  await page.getByText('通过 2', { exact: true }).waitFor()
  assert.equal(
    await page.locator('.rhActual').filter({ hasText: 'O2 · 不发放 · 已领取' }).count(),
    2,
  )
  assert.doesNotMatch(await page.locator('.rhResults').innerText(), /漏发|多发/)
})

test('分类决定的发券建议待确认，固定积分仍按原规则核对并发现改图后的偏差', async (t) => {
  controlledOnline(t, (ctx) => ({ scenes: [candidate(ctx, 10001)] }))
  const { draft, browser } = await lab(t, {
    modelGateway: { provider: 'deepseek', model: 'deepseek-flash' },
  })
  const doc = c.template('reward')
  const { nodes, edges } = doc.definition
  nodes.push(c.createNode('points'), c.createNode('classify'))
  doc.layout.points = { x: 260, y: 120 }
  doc.layout.classify = { x: 260, y: 240 }
  edges.find((e) => e.target === 'condition').target = 'points'
  edges.push({ source: 'points', sourcePort: 'next', target: 'classify' })
  edges.push({ source: 'classify', sourcePort: 'next', target: 'condition' })
  nodes
    .find((n) => n.type === 'condition')
    .config.when.rules.push({
      field: 'classify.category',
      operator: 'eq',
      value: '沉睡',
    })
  const flow = await draft(doc)
  const page = await browser(flow.id, 'operator', 'workflows/' + flow.id)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const list = page.locator('.rhScenes')
  await click('活动预演')
  await click('自定义')
  await page.getByLabel('自定义数量').fill('1')
  await click('生成用例')
  await list.getByText('待确认', { exact: true }).waitFor()
  await click('详情')
  assert.match(
    await list.locator('.rhSceneDetail').innerText(),
    /AI 建议.*发券.*100 积分.*待确认/s,
  )
  await page.locator('.react-flow__node[data-id="points"]').click()
  await page.getByLabel('积分数量').fill('200')
  await click('执行用例（1）')
  await click('详情')
  const result = page.locator('.rhResult')
  assert.match(await result.innerText(), /100 积分.*200 积分.*失败.*积分或入账次数不符/s)
  assert.equal(await result.getByRole('button', { name: '去确认' }).count(), 1)
  assert.doesNotMatch(await result.innerText(), /漏发|结束分支不符/)
  await click('去确认')
  await click('符合预期')
  await page.getByText('本轮已人工核对', { exact: true }).waitFor()
  assert.match(await result.innerText(), /失败.*积分或入账次数不符/s)
  await click('返回场景清单')
  await list.getByText(/沿用已确认预期/).waitFor()
  assert.doesNotMatch(await list.innerText(), /待确认/)
  await page.getByLabel('积分数量').fill('100')
  await click('执行用例（1）')
  await page.getByText('通过 1', { exact: true }).waitFor()
  await click('详情')
  assert.doesNotMatch(
    await result.locator('.rhSceneDetail').innerText(),
    /AI 建议（发券）|待确认/,
  )
})

test('复测历史 AI 建议，待确认的第二单在列表、详情和分析都不报漏发', async (t) => {
  const { draft, browser, api } = await lab(t)
  const { definition } = c.template('reward')
  const flow = await draft()
  const scene = doubleOrder(definition, true)
  for (const item of scene.sample.expected) {
    item.endNodeId = item.reason
    delete item.reason
  }
  await api('rehearsals/sets', {
    workflowId: flow.id,
    requestId: crypto.randomUUID(),
    name: '旧版复购建议',
    brief: '',
    sourceDefinition: definition,
    scenes: [
      {
        ...scene,
        id: 'old',
        origin: 'AI',
        name: scene.sample.name,
        expectationSource: 'ai',
      },
    ],
  })
  const page = await browser(flow.id, 'operator', 'workflows/' + flow.id)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await click('活动预演')
  await click('历史场景')
  await click('使用这组场景')
  await click('执行用例（1）')
  const rows = page.locator('.rhResults')
  await rows.getByText('潜在风险 · 待确认').waitFor()
  assert.match(await rows.innerText(), /O2 · 20 元券.*O2 · 不发放 · 已领取.*定位限领规则/s)
  assert.doesNotMatch(await rows.innerText(), /漏发|多发/)
  await click('更多分析')
  await click('相同问题')
  await click('详情')
  assert.match(await page.locator('.rhAnswer').innerText(), /O2/)
  assert.doesNotMatch(await page.locator('.lab .rhScroll').innerText(), /漏发|多发/)
  await click('去确认')
  await click('符合预期')
  await page.getByText('通过 1', { exact: true }).waitFor()
  await click('全部场景')
  await click('详情')
  assert.doesNotMatch(await rows.innerText(), /漏发|多发/)
  await click('全部重新预演')
  await rows.getByText('沿用已确认预期').waitFor()
  assert.match(await rows.innerText(), /O2 · 不发放.*通过/s)
})

test('修改用例名称不改变 AI 建议和风险，调整预期后按人工值核对', async (t) => {
  const calls = controlledOnline(t, (ctx) => ({ scenes: [candidate(ctx)] }))
  const { draft, browser, db } = await lab(t, {
    modelGateway: { provider: 'deepseek', model: 'deepseek-flash' },
  })
  const flow = await draft(c.template('reward'), '')
  const page = await browser(flow.id, 'operator', 'workflows/' + flow.id)
  page.setDefaultTimeout(5000)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await click('活动预演')
  await click('自定义')
  await page.getByLabel('自定义数量').fill('1')
  await click('生成用例')
  await page.locator('.rhScenes').getByText('待确认', { exact: true }).waitFor()
  await click('编辑 会员支付 100 元')
  const form = page.getByRole('dialog')
  await form.getByLabel('场景名称').fill('满额订单')
  await click('保存场景')
  await form.waitFor({ state: 'hidden' })
  const [{ scenes }] = await db.query('SELECT scenes FROM rehearsal_sets ORDER BY version DESC')
  assert.equal(scenes[0].expectationSource, 'ai')
  assert.equal(scenes[0].risk.field, 'couponsFen')
  assert.equal(scenes[0].sample.expected[0].endNodeId, 'issued')
  await click('编辑 满额订单')
  await form.getByLabel('券面额（元）').fill('30')
  await click('保存场景')
  await form.waitFor({ state: 'hidden' })
  await page.locator('.rhScenes').getByText('30 元券').waitFor()
  const [{ scenes: edited }] = await db.query(
    'SELECT scenes FROM rehearsal_sets ORDER BY version DESC',
  )
  assert.deepEqual(edited[0].editedFields, [{ eventId: 'E1', field: 'couponsFen' }])
  assert.equal(await page.locator('.rhScenes').getByText('待确认', { exact: true }).count(), 0)
  assert.equal(edited[0].question, undefined)
  assert.equal(edited[0].risk, undefined)
  assert.equal(edited[0].sample.expected[0].endNodeId, 'issued')
  await click('执行用例（1）')
  await page.getByText('失败 1', { exact: true }).waitFor()
  assert.match(await page.locator('.rhResult').innerText(), /30 元券.*20 元券.*券面额不符/s)
  await click('返回场景清单')
  await click('编辑 满额订单')
  await form.getByLabel('券面额（元）').clear()
  await click('保存场景')
  await form.waitFor({ state: 'hidden' })
  const [{ scenes: changed }] = await db.query(
    'SELECT scenes FROM rehearsal_sets ORDER BY version DESC',
  )
  assert.equal(changed[0].sample.expected[0].endNodeId, undefined)
  assert.equal(changed[0].sample.expected[0].reason, undefined)
  assert.equal(calls.length, 1)
})

test('修改首单输入或预期保留第二单的 AI 疑点，只改金额格式不算人工预期', async (t) => {
  const calls = controlledOnline(t, (ctx) => {
    const scene = candidate(ctx, 12000)
    const second = { eventId: 'E2', orderId: 'O2' }
    scene.sample.events.push({
      ...scene.sample.events[0],
      ...second,
      occurredAt: '2026-12-17T08:00:00+08:00',
    })
    scene.sample.expected.push({ ...scene.sample.expected[0], ...second, couponsFen: [] })
    scene.risk = { eventId: 'E2', field: 'couponsFen' }
    scene.question = '第二单也发券吗？'
    return { scenes: [scene] }
  })
  const { draft, browser, db } = await lab(t, {
    modelGateway: { provider: 'deepseek', model: 'deepseek-flash' },
  })
  const flow = await draft(c.template('reward'), '')
  const page = await browser(flow.id, 'operator', 'workflows/' + flow.id)
  page.setDefaultTimeout(5000)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await click('活动预演')
  await click('自定义')
  await page.getByLabel('自定义数量').fill('1')
  await click('生成用例')
  const form = page.getByRole('dialog')
  for (const [field, value] of [
    ['券面额（元）', '20.00'],
    ['实付（元）', '121'],
    ['券面额（元）', '30'],
  ]) {
    await click('编辑 会员支付 120 元')
    await form.getByLabel(field).first().fill(value)
    if (field === '实付（元）') await form.getByLabel(/我已重新核对预期/).check()
    await click('保存场景')
    await form.waitFor({ state: 'hidden' })
    const [{ scenes }] = await db.query(
      'SELECT scenes FROM rehearsal_sets ORDER BY version DESC',
    )
    assert.equal(scenes[0].expectationSource, 'ai')
    assert.deepEqual(scenes[0].uncertainFields, [])
    assert.deepEqual(scenes[0].risk, { eventId: 'E2', field: 'couponsFen' })
    assert.equal(scenes[0].question, '第二单也发券吗？')
  }
  await click('执行用例（1）')
  await page.getByText('失败 1', { exact: true }).waitFor()
  await click('详情')
  await page
    .locator('.rhAnswer')
    .getByText(/第二单也发券吗/)
    .waitFor()
  assert.match(await page.locator('.rhResult').innerText(), /30 元券.*20 元券.*券面额不符/s)
  assert.match(await page.locator('.rhAnswer').innerText(), /O2/)
  await click('去确认')
  assert.match(await page.locator('.rhDecision').innerText(), /O2/)
  assert.equal(calls.length, 1)
})

test('混合预期按事件生效，第一笔由运营指定应发券就不再询问边界', async (t) => {
  controlledOnline(t, (ctx) => {
    const scene = candidate(ctx)
    const next = candidate(ctx, 11000)
    const ids = { eventId: 'E2', orderId: 'O2' }
    scene.sample.events.push({ ...next.sample.events[0], ...ids })
    scene.sample.expected.push({ ...next.sample.expected[0], ...ids })
    return { scenes: [scene] }
  })
  const { draft, browser } = await lab(t, {
    modelGateway: { provider: 'deepseek', model: 'deepseek-flash' },
  })
  const doc = c.template('reward')
  doc.definition.nodes.find((n) => n.id === 'condition').config.when.rules[1].operator = 'gt'
  const flow = await draft(doc, '')
  const page = await browser(flow.id, 'operator', 'workflows/' + flow.id)
  page.setDefaultTimeout(5000)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await click('活动预演')
  await click('自定义')
  await page.getByLabel('自定义数量').fill('1')
  await click('生成用例')
  await click('编辑 会员支付 100 元')
  const form = page.getByRole('dialog')
  await form.getByLabel('券面额（元）').first().fill('20')
  await click('保存场景')
  await form.waitFor({ state: 'hidden' })
  await click('执行用例（1）')
  await page.locator('.rhResult').waitFor()
  assert.match(await page.locator('.rhResult').innerText(), /失败.*漏发/s)
  await click('详情')
  assert.equal(await page.getByRole('button', { name: '去确认' }).count(), 0)
})

test('PC 当前画布在线生成、确认 100 元未领券不符合、修改后按同一输入重跑', async (t) => {
  const calls = controlledOnline(t, (ctx) => ({ scenes: [candidate(ctx)] }))
  const { draft, browser, db } = await lab(t, {
    modelGateway: { provider: 'deepseek', model: 'deepseek-flash' },
  })
  const doc = c.template('reward')
  doc.definition.nodes.find((n) => n.id === 'condition').config.when.rules[1].operator = 'gt'
  const flow = await draft(doc, '')
  const page = await browser(flow.id, 'operator', 'workflows/' + flow.id)
  page.setDefaultTimeout(4800)
  await page.setViewportSize({ width: 1280, height: 800 })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const see = (text) => page.getByText(text, { exact: true }).first().waitFor()
  await click('活动预演')
  await click('自定义')
  await page.getByLabel('自定义数量').fill('1')
  await click('生成用例')
  await click('执行用例（1）')
  await see('预演结果')
  await click('生成记录')
  await page
    .getByRole('dialog')
    .getByText(/第 1 批.*deepseek-flash.*preflight-v5/)
    .waitFor()
  await page.keyboard.press('Escape')
  await see('潜在风险 · 待确认')
  await click('详情')
  await click('去确认')
  await click('稍后处理')
  await click('去确认')
  await click('不符合预期')
  await page.getByLabel('应发券面额（元）').fill('20')
  await click('保存决定')
  await see('失败 · 不符合预期')
  await click('定位金额判断')
  await page.getByLabel('比较方式').last().selectOption('gte')
  await see('画布已修改，等待复测')
  await click('全部重新预演')
  await see('通过 · 业务核对')
  await see('1 个已修复')
  await click('更多分析')
  await click('查看流程覆盖')
  await page.getByText(/走到 1 .* 2 个条件出口/).waitFor()
  assert.match(
    await page
      .locator('.rhScroll > .rhLine')
      .filter({ hasText: '金额边界' })
      .first()
      .innerText(),
    /已验证/,
  )
  await click('全部场景')
  await click('返回场景清单')
  await page
    .getByText(/20 元券/)
    .first()
    .waitFor()
  await click('编辑 会员支付 100 元')
  const form = page.getByRole('dialog')
  assert.equal(await form.getByLabel('券面额（元）').inputValue(), '20')
  await form.getByLabel('场景名称').fill('满额复测')
  await click('保存场景')
  await form.waitFor({ state: 'hidden' })
  await page
    .locator('.rhScenes')
    .getByText(/沿用已确认预期/)
    .waitFor()
  await click('执行用例（1）')
  await see('通过 · 业务核对')
  assert.equal(calls.length, 1)
  assert.equal((await db.query('select * from rehearsal_reviews')).length, 2)
  assert.equal((await db.query('select * from rehearsal_runs')).length, 3)
  assert.equal(
    await page.locator('.lab').evaluate((el) => el.scrollWidth > el.clientWidth),
    false,
  )
})

test('待确认问题按事件筛选，断线只重试决定，回放可纠正且检测并发冲突', async (t) => {
  const calls = controlledOnline(t, (ctx) => ({ scenes: [candidate(ctx)] }))
  const { draft, browser, db, api } = await lab(t, {
    modelGateway: { provider: 'deepseek', model: 'deepseek-flash' },
  })
  const flow = await draft(c.template('reward'), '')
  const page = await browser(flow.id, 'operator', 'workflows/' + flow.id)
  page.setDefaultTimeout(6000)
  await page.setViewportSize({ width: 1440, height: 960 })
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const see = (text) => page.getByText(text, { exact: true }).first().waitFor()
  await click('活动预演')
  await click('自定义')
  await page.getByLabel('自定义数量').fill('1')
  await click('生成用例')
  await click('执行用例（1）')
  await click('更多分析')
  await click('查看待确认问题')
  await click('详情')
  await click('去确认')
  await page.route(
    '**/rehearsals/runs/*/reviews',
    async (route) => {
      await route.fetch()
      await route.abort()
    },
    { times: 1 },
  )
  await click('符合预期')
  await page.getByRole('dialog').getByRole('alert').waitFor()
  await click('符合预期')
  await click('全部场景')
  await see('通过 · 业务核对')
  const [run] = await db.query('SELECT id,version FROM rehearsal_runs')
  const [review] = await db.query('SELECT entry FROM rehearsal_reviews')
  assert.equal(review.entry.decision, 'accept')
  await page.reload()
  await click('活动预演')
  await click('预演记录')
  await click('回放')
  await click('详情')
  await click('更正决定')
  const { field, sceneId, eventId } = review.entry
  await api('rehearsals/runs/' + run.id + '/reviews', {
    requestId: crypto.randomUUID(),
    version: run.version,
    field,
    sceneId,
    eventId,
    decision: 'defer',
  })
  await click('符合预期')
  await click('刷新确认记录')
  await see('潜在风险 · 待确认')
  await click('去确认')
  await click('不符合预期')
  await click('保存决定')
  await see('失败 · 不符合预期')
  assert.equal((await db.query('select * from rehearsal_reviews')).length, 3)
  assert.equal(calls.length, 1)
})

test('最后一张券用尽，覆盖显示已核对库存并区分业务判断', async (t) => {
  controlledOnline(t, (ctx) => {
    const scene = candidate(ctx, 11000)
    scene.targetNodeId = ctx.nodes.find((n) => n.type === 'coupon').id
    scene.check = 'stock'
    scene.angles = ['库存不足']
    delete scene.question
    scene.sample.initialState.openingStock = 0
    scene.sample.expected[0].couponsFen = []
    return { scenes: [scene] }
  })
  const { draft, browser } = await lab(t, {
    modelGateway: { provider: 'deepseek', model: 'deepseek-flash' },
  })
  const flow = await draft(c.template('reward'), '')
  const page = await browser(flow.id, 'operator', 'workflows/' + flow.id)
  page.setDefaultTimeout(5000)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await click('活动预演')
  await click('自定义')
  await page.getByLabel('自定义数量').fill('1')
  await click('生成用例')
  await click('执行用例（1）')
  await page.getByText('通过 · 符合预期', { exact: true }).waitFor()
  await click('详情')
  await page.getByText(/执行检查通过/).click()
  await page.getByText(/库存检查 · 起始 0 张/).waitFor()
  await click('更多分析')
  await click('查看流程覆盖')
  assert.match(
    await page
      .locator('.rhScroll > .rhLine')
      .filter({ hasText: '库存不足' })
      .first()
      .innerText(),
    /已验证/s,
  )
})

test('完整预期的事件在等待节点异常时只显示中断，不推断权益漏发', async (t) => {
  const { draft, browser, api } = await lab(t)
  const document = c.template('welcome')
  document.definition.nodes.find((n) => n.type === 'delay').config = {
    duration: 999999999,
    unit: 'days',
  }
  const flow = await draft(document, '')
  const [, sample] = await api('simulations/examples')
  const set = await api('rehearsals/sets', {
    workflowId: flow.id,
    requestId: crypto.randomUUID(),
    name: '等待异常',
    brief: '',
    sourceDefinition: document.definition,
    scenes: [
      {
        origin: '手工',
        purpose: '核实等待时间',
        id: 'wait',
        name: '等待失败',
        angles: ['动作时刻'],
        sample,
      },
    ],
  })
  await api('rehearsals/runs', {
    workflowId: flow.id,
    requestId: crypto.randomUUID(),
    setVersionId: set.id,
    definitionSnapshot: document.definition,
    sceneIds: ['wait'],
  })
  const p = await browser(flow.id, 'operator', 'workflows/' + flow.id)
  p.setDefaultTimeout(5000)
  const click = (name) => p.getByRole('button', { name, exact: true }).click()
  await click('活动预演')
  await click('预演记录')
  await click('回放')
  await p.getByText('失败 · 执行异常', { exact: true }).waitFor()
  await click('详情')
  const text = await p.locator('.rhResult').innerText()
  assert.doesNotMatch(text, /漏发|多发|数量与预期不符|积分或入账次数不符|短信条数不符/)
  assert.match(text, /执行中断，未完成业务核对/)
})
