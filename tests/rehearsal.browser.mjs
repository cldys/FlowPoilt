import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { resolve } from 'node:path'
import { withHttp } from './http-fixture.mjs'
import { lab, contracts as c } from './copilot/fixture.mjs'
import { candidate, controlledOnline } from './preflight-fixture.mjs'

// Fixtures represent previously saved inputs with independently specified expectations.
// The application never generates these from descriptions.
function group(saved, brief = c.rewardBrief) {
  const sourceDefinition = saved.document.definition
  const plan = c.localScenePlan(brief, sourceDefinition)
  return {
    workflowId: saved.id,
    requestId: crypto.randomUUID(),
    name: '人工核验组',
    brief: '',
    sourceDefinition,
    scenes: plan.scenes.slice(0, plan.count).map((s) => ({ ...s, origin: '人工录入' })),
  }
}
const startButton = (p) => p.getByRole('button', { name: /^执行用例（\d+）$/ })

test('活动预演独立预期按当前画布运行，局部复测不覆盖整组，历史可复用', async (t) => {
  await withHttp(
    t,
    async ({ base, cfg, db }) => {
      const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
      try {
        const p = await browser.newPage({ viewport: { width: 1280, height: 800 } })
        const errors = []
        p.on('pageerror', (e) => errors.push(e.message))
        p.setDefaultTimeout(6000)
        const click = (name) => p.getByRole('button', { name, exact: true }).click()
        const see = (text) => p.getByText(text, { exact: true }).first().waitFor()
        await p.goto(new URL(base).origin)
        await p.locator('#email').fill('operator-a@flowpilot.test')
        await p.locator('#password').fill(cfg.DEMO_PASSWORD)
        await click('登录')
        await p.locator('.examples button').filter({ hasText: '会员满额礼' }).click()
        const created = p.waitForResponse(
          (r) => r.url().endsWith('/api/workflows') && r.request().method() === 'POST',
        )
        await click('保存并编排')
        const saved = await (await created).json()
        const row = await p.request.post(new URL('/api/rehearsals/sets', base).href, {
          data: group(saved),
          headers: { 'X-FlowPilot': 'web' },
        })
        assert.equal(row.status(), 201)
        await p.getByLabel('比较方式').last().selectOption('gt')
        await p.locator('.react-flow__node[data-id="coupon"]').click()
        await p.getByLabel('限领规则').selectOption('day')
        await click('活动预演')
        assert.equal(await p.getByLabel('仿真用例').count(), 0)
        await click('继续查看场景')
        await see('选中 6 个场景，共 8 笔事件')
        assert.equal((await db.query('SELECT * FROM rehearsal_runs')).length, 0)
        await startButton(p).click()
        await see('失败 2')
        await click('展开预演')
        await click('定位金额判断')
        await p.waitForFunction(() => {
          const rect = document
            .querySelector('.react-flow__node[data-id="condition"]')
            .getBoundingClientRect()
          const board = document.querySelector('.board').getBoundingClientRect()
          return rect.top >= board.top && rect.bottom <= board.bottom
        })
        await p.getByLabel('比较方式').last().selectOption('gte')
        await click('定位限领规则')
        await p.getByLabel('限领规则').selectOption('campaign')
        await click('复测失败场景')
        await see('另 4 个场景未复测')
        await click('全部重新预演')
        await see('通过 6')
        await see('2 个已修复')
        assert.equal(await p.getByText(/无可比结果/).count(), 0)
        await click('预演记录')
        await p.getByRole('button', { name: '回放', exact: true }).last().click()
        await see('只读回放')
        await see('失败 2')
        await click('历史场景')
        await click('使用这组场景')
        await see('选中 6 个场景，共 8 笔事件')
        assert.equal((await db.query('SELECT * FROM rehearsal_runs')).length, 3)
        assert.deepEqual(await db.query('SELECT * FROM ai_calls'), [])
        assert.deepEqual(await db.query('SELECT * FROM demo_actions'), [])
        assert.deepEqual(errors, [])
      } finally {
        await browser.close()
      }
    },
    resolve('apps/web/dist'),
  )
})

async function editor(
  t,
  doc = c.template('reward'),
  brief = c.rewardBrief,
  withGroup = true,
  modelGateway,
) {
  const f = await lab(t, { modelGateway })
  const saved = await f.draft(doc, brief)
  if (withGroup) await f.api('rehearsals/sets', group(saved, brief))
  const p = await f.browser(saved.id, 'operator', 'workflows/' + saved.id)
  p.setDefaultTimeout(5000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  const button = (name) => p.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const see = (text) => p.getByText(text, { exact: true }).first().waitFor()
  await click('活动预演')
  return { ...f, p, button, click, see, saved }
}
test('离线复用、保存失败可重试、关闭重开继续核对，编辑不会覆盖选择', async (t) => {
  const { p, button, click, see, db } = await editor(t)
  await click('继续查看场景')
  await p.route('**/api/rehearsals/sets', (route) => route.abort(), { times: 1 })
  await click('更多操作')
  await click('改名')
  await p.getByLabel('场景集名称').fill('另存名称')
  await click('保存名称')
  await click('重试')
  await see('另存名称')
  await click('关闭活动预演')
  assert.ok(await button('活动预演').evaluate((el) => el === document.activeElement))
  await click('活动预演')
  await click('继续查看场景')
  await p.getByLabel('全选场景').uncheck()
  assert.ok(await startButton(p).isDisabled())
  assert.equal(await button('高级调试').count(), 0)
  await p.getByLabel('选择 次日复购').check()
  await click('更多操作')
  assert.ok(await button('高级调试').isEnabled())
  await click('更多操作')
  await click('次日复购')
  await click('复制 次日复购')
  await see('选中 2 个场景，共 4 笔事件')
  await click('次日复购 副本')
  await click('删除 次日复购 副本')
  await see('选中 1 个场景，共 2 笔事件')
  await click('撤销删除')
  await see('选中 2 个场景，共 4 笔事件')
  assert.deepEqual(await db.query('SELECT * FROM rehearsal_runs'), [])
  assert.deepEqual(await db.query('SELECT * FROM ai_calls'), [])
})
test('PC 展开后按键复用历史场景，保留选择和定位，未到达的分支不能认定为已验证', async (t) => {
  const { click, button, see, p } = await editor(t)
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 1440, height: 960 },
  ]) {
    await p.setViewportSize(viewport)
    await click('展开预演')
    await click('历史场景')
    await button('使用这组场景').first().press('Enter')
    await see('选中 6 个场景，共 8 笔事件')
    await p.getByLabel('全选场景').uncheck()
    await p.getByLabel('选择 差一分').check()
    const rect = await startButton(p).boundingBox()
    assert.ok(rect.y + rect.height <= viewport.height && rect.x + rect.width <= viewport.width)
    await startButton(p).click()
    await see('通过 1')
    await click('更多分析')
    await click('查看流程覆盖')
    await p
      .locator('.rhLine')
      .filter({ hasText: '金额边界' })
      .filter({ hasText: '差一分' })
      .waitFor()
    await p
      .locator('.rhLine')
      .filter({ hasText: '未验证' })
      .filter({ hasText: '发放优惠券' })
      .waitFor()
    await click('收起预演')
    await click('返回场景清单')
    await see('选中 1 个场景，共 1 笔事件')
    await click('新建场景组')
  }
})
test('提前 12 小时通知能看到时间证据、未验证的角度和用户明细', async (t) => {
  const doc = c.template('welcome')
  doc.definition.nodes.find((n) => n.type === 'delay').config.duration = 60
  const { p, click } = await editor(
    t,
    doc,
    '注册即发一张 20 元优惠券。72 小时后查询新订单，已支付则赠送 100 积分，否则发送一条优惠券提醒。',
  )
  await click('继续查看场景')
  await startButton(p).click()
  await p
    .getByText(/短信发送提前 12 小时/)
    .first()
    .waitFor()
  await click('更多分析')
  await click('用户明细')
  await p.locator('.rhTimeline').filter({ hasText: '短信' }).first().waitFor()
  await click('查看流程覆盖')
  await p
    .locator('.rhLine')
    .filter({ hasText: '动作时刻' })
    .filter({ hasText: '发现偏差' })
    .waitFor()
})

test('旧轮仅按原快照续跑，整轮导入不补写原文，核对后另存且保留五笔共享事件', async (t) => {
  const { p, api, saved, click, see, db } = await editor(t, undefined, undefined, false)
  const [example] = await api('simulations/examples')
  const legacy = await api('simulations', {
    ...example,
    workflowId: saved.id,
    definitionSnapshot: saved.document.definition,
    command: { mode: 'step' },
  })
  await click('预演记录')
  await click('继续旧预演')
  await click('运行至结束')
  await see('1 / 1 个场景符合预期')
  await click('整轮导入为待核对场景')
  const adopt = p.getByLabel('我已核对并确认沿用旧预期')
  assert.equal(await adopt.isChecked(), false)
  await adopt.check()
  await click('另存为新版场景')
  await see('选中 1 个场景，共 5 笔事件')
  await startButton(p).click()
  await see('通过 1')
  const versions = await db.query('SELECT brief,scenes FROM rehearsal_sets ORDER BY version')
  assert.deepEqual(
    versions.map((v) => v.brief),
    [''],
  )
  for (const v of versions) {
    assert.equal(v.scenes.length, 1)
    assert.deepEqual(v.scenes[0].sample.events, legacy.events)
    assert.deepEqual(v.scenes[0].sample.expected, legacy.expected)
  }
  await click('预演记录')
  await click('回放旧记录')
  await see('只读回放')
  assert.equal(await p.getByText('运行至结束').count(), 0)
  assert.equal((await db.query('SELECT id FROM simulation_runs')).length, 1)
})

test('翻页重试、旧版本编辑冲突可另存，历史画布不覆盖更换触发后的草稿', async (t) => {
  const { saved, api, p, click, button, see, db } = await editor(t, undefined, undefined, false)
  const { definition } = saved.document
  const req = { mode: 'new', count: 1, angles: ['金额边界'], focus: '差一分' }
  const { scenes } = c.generateScenes(c.rewardBrief, definition, req)
  let baseId
  for (let i = 0; i < 11; i++) {
    const row = await api('rehearsals/sets', {
      workflowId: saved.id,
      requestId: crypto.randomUUID(),
      name: '版本 ' + (i + 1),
      brief: '',
      sourceDefinition: definition,
      scenes,
      baseId,
    })
    baseId = row.id
  }
  await click('历史场景')
  await button('下一页').waitFor()
  await p.route('**/api/rehearsals/sets?page=2*', (route) => route.abort(), { times: 1 })
  await click('下一页')
  await click('加载失败，重试')
  await click('使用这组场景')
  await click('更多操作')
  await click('改名')
  await p.getByLabel('场景集名称').fill('另存旧稿')
  await click('保存名称')
  await click('将修改另存为新组')
  await see('另存旧稿')
  const doc = c.template('welcome')
  await api(
    'workflows/' + saved.id + '/draft',
    { baseRevision: 1, document: doc, brief: saved.brief, title: saved.title },
    'operator',
    'PUT',
  )
  await p.reload()
  await click('活动预演')
  await click('继续查看场景')
  await see('没有匹配的触发事件')
  assert.ok(await startButton(p).isDisabled())
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
  assert.deepEqual((await api('workflows/' + saved.id)).document, doc)
})

test('撤权后的重跑和历史加载清理可见场景与报告', async (t) => {
  const { p, click, see } = await editor(t)
  await click('继续查看场景')
  await startButton(p).click()
  await see('通过 6')
  await p.route('**/api/rehearsals/runs', (route) => route.fulfill({ status: 403 }))
  await click('全部重新预演')
  await p.locator('.lab').waitFor({ state: 'hidden' })
  await p.route('**/api/rehearsals/sets?*', (route) => route.fulfill({ status: 404 }))
  await click('活动预演')
  await p.locator('.lab').waitFor({ state: 'hidden' })
  assert.equal(await p.getByText('恰好满额').count(), 0)
})

test('画布字段编辑到一半仍能回放，不能在无效画布上复测', async (t) => {
  const { p, click, button, see } = await editor(t)
  await click('继续查看场景')
  await startButton(p).click()
  await see('通过 6')
  await p.locator('.react-flow__node[data-id="coupon"]').click()
  await p.getByLabel('优惠券模板').fill('')
  await click('预演记录')
  await click('回放')
  await see('只读回放')
  assert.ok(await button('用当前画布复测').isDisabled())
  await p.getByLabel('优惠券模板').fill('通用满减券')
  assert.ok(await button('用当前画布复测').isEnabled())
})

test('覆盖按证据区分，提前提醒不改变已验证的顺序，缺少资格证据不打标', async (t) => {
  const doc = c.template('welcome')
  doc.definition.nodes.find((n) => n.type === 'delay').config.duration = 60
  const brief =
    '注册即发一张 20 元优惠券。72 小时后查询新订单，已支付则赠送 100 积分，否则发送一条优惠券提醒。'
  const { api, saved, p, click } = await editor(t, doc, brief, false)
  const sample = c.generateScenes(brief, doc.definition, {
    mode: 'new',
    focus: '始终未支付',
    count: 1,
    angles: ['未支付提醒'],
  }).scenes[0]
  await api('rehearsals/sets', {
    workflowId: saved.id,
    name: '分开核验',
    brief: '',
    sourceDefinition: doc.definition,
    requestId: crypto.randomUUID(),
    scenes: [{ ...sample, angles: ['动作时刻', '动作顺序', '参与资格'] }],
  })
  await click('历史场景')
  await click('使用这组场景')
  await startButton(p).click()
  await click('更多分析')
  await click('查看流程覆盖')
  for (const [angle, status] of [
    ['动作时刻', '发现偏差'],
    ['动作顺序', '已验证'],
    ['参与资格', '未验证'],
  ])
    await p
      .locator('.rhLine')
      .filter({ has: p.getByText(angle, { exact: true }) })
      .filter({ hasText: status })
      .waitFor()
})

test('冲突后另存以最新输入为准，混选时展示没有预期的判断依据', async (t) => {
  const { p, api, saved, click, see, db } = await editor(t)
  await click('继续查看场景')
  await click('编辑 差一分')
  const dialog = p.getByRole('dialog')
  const [set] = await db.query('SELECT * FROM rehearsal_sets WHERE workflow_id=$1', [saved.id])
  await api('rehearsals/sets', {
    requestId: crypto.randomUUID(),
    workflowId: saved.id,
    baseId: set.id,
    name: '其他页的修改',
    scenes: set.scenes,
    brief: set.brief,
    sourceDefinition: saved.document.definition,
  })
  await dialog.getByLabel('检查目的').fill('首版目的')
  await click('保存场景')
  await dialog.getByText(/已有更新版本/).waitFor()
  await dialog.getByLabel('检查目的').fill('最新目的')
  await dialog.getByLabel('设定预期').uncheck()
  assert.equal(await dialog.getByText('将修改另存为新组').count(), 0)
  await click('保存场景')
  await dialog.getByText('将修改另存为新组').click()
  await dialog.waitFor({ state: 'hidden' })
  await see('业务意图待核实')
  await startButton(p).click()
  await p.getByRole('button', { name: '全部重新预演', exact: true }).waitFor()
  const [group] = await db.query(
    'SELECT scenes FROM rehearsal_sets ORDER BY created_at DESC LIMIT 1',
  )
  assert.equal(group.scenes.find((s) => s.name === '差一分').purpose, '最新目的')
})

test('改写和新增分开对照，保存滚动位置，无法定位已删节点时只看原快照', async (t) => {
  const doc = c.template('reward')
  doc.definition.nodes.find((n) => n.type === 'coupon').config.limit = 'day'
  const { click, see, p, button, api, saved } = await editor(t, doc)
  await click('继续查看场景')
  await startButton(p).click()
  await see('失败 1')
  await click('全部场景')
  const scroll = p.locator('.lab .rhScroll')
  await button('定位限领规则').focus()
  await scroll.evaluate((el) => (el.scrollTop = 30))
  const top = await scroll.evaluate((el) => el.scrollTop)
  assert.ok(top > 0)
  await p.keyboard.press('Enter')
  assert.equal(await scroll.evaluate((el) => el.scrollTop), top)
  await click('返回场景清单')
  await click('次日复购')
  await click('复制 次日复购')
  await click('编辑 次日复购')
  const dialog = p.getByRole('dialog')
  await dialog.getByLabel('实付').last().fill('188')
  await dialog.getByLabel('我已重新核对预期').check()
  await click('保存场景')
  await startButton(p).click()
  await see('1 个已改写')
  await see('1 个新增场景')
  await click('更多分析')
  await click('相同问题')
  await see('同一问题涉及 2 个场景')
  assert.equal(await button('定位限领规则').count(), 1)
  await click('关闭活动预演')
  await click('活动预演')
  await click('预演记录')
  await button('回放').first().click()
  await see('只读回放')
  await see('1 个已改写')
  await see('1 个新增场景')
  const fresh = c.template('welcome')
  for (const node of fresh.definition.nodes)
    if (node.id === 'coupon') node.id = 'differentCoupon'
  for (const edge of fresh.definition.edges) {
    if (edge.source === 'coupon') edge.source = 'differentCoupon'
    if (edge.target === 'coupon') edge.target = 'differentCoupon'
  }
  if (fresh.layout.coupon) {
    fresh.layout.differentCoupon = fresh.layout.coupon
    delete fresh.layout.coupon
  }
  await api(
    'workflows/' + saved.id + '/draft',
    { baseRevision: saved.revision, title: saved.title, document: fresh, brief: saved.brief },
    'operator',
    'PUT',
  )
  await p.reload()
  await click('活动预演')
  await click('预演记录')
  await button('回放').last().click()
  await see('节点已删除或类型已变化，请查看当时快照')
  assert.equal(await button('定位限领规则').count(), 0)
})
test('长说明不遮挡操作，补测缺口保留选中场景并传递实际方向', async (t) => {
  const prompts = controlledOnline(t, (ctx) => ({
    scenes: [candidate(ctx, ctx.mode === 'new' ? 10001 : 9999)],
  }))
  const { p, click, button } = await editor(
    t,
    c.template('reward'),
    '较长的规则说明'.repeat(210),
    false,
    { provider: 'deepseek', model: 'deepseek-flash' },
  )
  await p.setViewportSize({ width: 1280, height: 800 })
  const rect = await button('生成用例').boundingBox()
  assert.ok(rect.y + rect.height <= 800)
  await click('生成用例')
  await click('执行用例（1）')
  await click('更多分析')
  await click('查看流程覆盖')
  await click('补测重复领取')
  await p.getByText(/补测方向.*重复领取/).waitFor()
  await click('生成补充场景')
  await click('确认补充')
  await button('执行用例（2）').waitFor()
  assert.equal(prompts.length, 6)
  const supplement = JSON.parse(prompts[3].messages.at(-1).content)
  assert.ok(supplement.priority.includes('重复领取'))
  assert.doesNotMatch(JSON.stringify(prompts), /较长的规则说明/)
})

test('到期同刻支付应赠分却发了短信，不能认定积分时刻已验证', async (t) => {
  const doc = c.template('welcome')
  doc.definition.nodes.find((n) => n.type === 'delay').config.duration = 60
  const { p, click, see } = await editor(
    t,
    doc,
    '注册即发一张 20 元优惠券。72 小时后查询新订单，已支付则赠送 100 积分，否则发送一条优惠券提醒。',
  )
  await click('继续查看场景')
  await p.getByLabel('全选场景').uncheck()
  await p.getByLabel('选择 到期同刻支付').check()
  await startButton(p).click()
  await see('失败 1')
  await click('更多分析')
  await click('查看流程覆盖')
  await p
    .locator('.rhLine')
    .filter({ has: p.getByText('动作时刻', { exact: true }) })
    .filter({ hasText: '未验证' })
    .waitFor()
  await p
    .locator('.rhLine')
    .filter({ has: p.getByText('时间边界', { exact: true }) })
    .filter({ hasText: '发现偏差' })
    .waitFor()
})

test('旧版场景复用须另存，默认不接受模型预期，取消核对不写入任何数据', async (t) => {
  const { saved, api, p, click, db, see } = await editor(t, undefined, undefined, false)
  const legacy = group(saved)
  legacy.brief = c.rewardBrief
  delete legacy.sourceDefinition
  await api('rehearsals/sets', legacy)
  await click('历史场景')
  await click('使用这组场景')
  const dialog = p.getByRole('dialog')
  await dialog.getByText('复用旧版场景').waitFor()
  const adopt = dialog.getByLabel('我已核对并确认沿用旧预期')
  assert.equal(await adopt.isChecked(), false)
  await adopt.check()
  await click('取消')
  assert.equal((await db.query('SELECT id FROM rehearsal_sets')).length, 1)
  await click('使用这组场景')
  assert.equal(await adopt.isChecked(), false)
  await click('另存为新版场景')
  await see('选中 6 个场景，共 8 笔事件')
  const [original, current] = await db.query(
    'SELECT source_definition,scenes,brief FROM rehearsal_sets ORDER BY created_at',
  )
  assert.ok(original.scenes.every((s) => s.sample.expected))
  assert.ok(current.scenes.every((s) => s.sample.expected === undefined))
  assert.equal(current.brief, '')
  assert.deepEqual(current.source_definition, saved.document.definition)
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
  assert.deepEqual(await db.query('SELECT id FROM ai_calls'), [])
})

test('无订单、无库存的流程不显示无关起始数据和订单输入', async (t) => {
  const document = c.template('reward')
  const paid = document.definition.nodes.find((n) => n.type === 'paid')
  const end = document.definition.nodes.find((n) => n.type === 'end')
  document.definition.nodes = [{ ...paid, type: 'manual', config: {} }, end]
  document.definition.edges = [
    { ...document.definition.edges[0], source: paid.id, target: end.id },
  ]
  document.layout = Object.fromEntries([paid, end].map((n) => [n.id, document.layout[n.id]]))
  const { p, click, button, api, saved } = await editor(t, document, '', false)
  const startAt = '2026-12-16T08:00:00+08:00'
  const name = '手动触发'
  await api('rehearsals/sets', {
    workflowId: saved.id,
    requestId: crypto.randomUUID(),
    name,
    brief: '',
    sourceDefinition: document.definition,
    scenes: [
      {
        id: 'manual',
        name,
        purpose: '核对手动触发流程',
        origin: '人工录入',
        angles: [],
        sample: {
          name,
          initialState: { startAt, openingStock: 0, users: [{ userId: 'U1', isMember: true }] },
          events: [{ type: 'manual', eventId: 'E1', userId: 'U1', occurredAt: startAt }],
        },
      },
    ],
  })
  await click('从历史场景选择')
  await click('使用这组场景')
  await click('编辑 手动触发')
  await p.getByRole('dialog', { name: '编辑场景' }).waitFor()
  assert.equal(await button('添加历史订单').count(), 0)
  assert.equal(await p.getByLabel('初始库存').count(), 0)
  assert.equal(await p.getByLabel('事件类型').locator('option[value="order.paid"]').count(), 0)
})
