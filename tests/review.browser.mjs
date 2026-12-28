import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, contracts as c } from './copilot/fixture.mjs'
import { controlledOnline, candidate } from './preflight-fixture.mjs'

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
  await click('生成场景')
  await click('开始预演（1）')
  await see('预演结果')
  await click('生成记录')
  await page
    .getByRole('dialog')
    .getByText(/第 1 批.*deepseek-flash.*preflight-v3/)
    .waitFor()
  await page.keyboard.press('Escape')
  await see('潜在风险 · 待确认')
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
  assert.equal(calls.length, 1)
  assert.equal((await db.query('select * from rehearsal_reviews')).length, 2)
  assert.equal((await db.query('select * from rehearsal_runs')).length, 2)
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
  await click('生成场景')
  await click('开始预演（1）')
  await click('查看待确认问题')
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
  await click('生成场景')
  await click('开始预演（1）')
  await page.getByText('通过 · 库存检查', { exact: true }).waitFor()
  await click('查看流程覆盖')
  assert.match(
    await page
      .locator('.rhScroll > .rhLine')
      .filter({ hasText: '库存不足' })
      .first()
      .innerText(),
    /已验证.*执行检查/s,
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
  const text = await p.locator('.rhResult').innerText()
  assert.doesNotMatch(text, /漏发|多发|数量与预期不符|积分或入账次数不符|短信条数不符/)
  assert.match(text, /执行中断，未完成业务核对/)
})
