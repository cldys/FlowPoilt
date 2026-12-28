import test from 'node:test'
import assert from 'node:assert/strict'
import { contracts as c, lab } from './fixture.mjs'

async function open(t, model) {
  const fixture = await lab(t)
  if (model) await fixture.gateway(model)
  const saved = await fixture.draft(c.template('reward'), c.rewardBrief)
  const page = await fixture.browser(saved.id, 'operator', 'workflows/' + saved.id)

  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const see = (text) => page.getByText(text, { exact: true }).first().waitFor()
  await click('活动预演')
  const rules = page.getByLabel('活动规则原文')
  await rules.waitFor()
  assert.equal(await rules.inputValue(), c.rewardBrief)
  assert.equal(await page.getByLabel('仿真用例').count(), 0)
  return { ...fixture, page, click, button, see, saved, rules }
}

test('无模型按原文生成并修改积分预期，独立判定，原样复测与回放', async (t) => {
  const { page, click, see, db, api, saved, button } = await open(t)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByText(/模型未启用，可手动添加/).waitFor()
  assert.ok(await button('AI 生成').isDisabled())
  await click('生成测试场景')
  await see('选中 6 个场景，共 8 笔事件')
  await click('编辑 非会员满额')
  const edit = page.getByRole('dialog', { name: '编辑场景' })
  await edit.getByLabel('预期积分').fill('-1')
  await click('保存场景')
  await edit.getByRole('alert').waitFor()
  await edit.getByLabel('预期积分').fill('35')
  await edit.getByLabel('入账次数').fill('1')
  await click('保存场景')
  await edit.waitFor({ state: 'hidden' })
  await page.getByRole('row').filter({ hasText: '35 积分' }).waitFor()
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
  await click('开始预演')
  await see('1 个偏差')
  await click('全部重新预演')
  await click('预演记录')
  await button('回放').nth(1).waitFor()
  const runs = await db.query(
    'SELECT r.results,r.scene_ids,s.scenes FROM rehearsal_runs r JOIN rehearsal_sets s ON s.id=r.set_version_id',
  )
  assert.equal(runs.length, 2)
  assert.deepEqual(runs[0].scenes, runs[1].scenes)
  assert.deepEqual(runs[0].scene_ids, runs[1].scene_ids)
  for (const { results, scenes } of runs) {
    const [wrong] = results.filter((r) => r.status === 'different')
    assert.equal(wrong.assertions[0].actual.points, 0)
    assert.equal(scenes.find((s) => s.id === wrong.sceneId).sample.expected[0].points, 35)
  }
  await button('回放').last().click()
  await see('只读回放')
  await see('1 个偏差')
  assert.equal(await page.getByRole('button', { name: /预审/ }).count(), 0)
  assert.deepEqual(await api('ai/calls'), [])
  assert.deepEqual(await db.query('SELECT id FROM executions'), [])
  assert.deepEqual(await db.query('SELECT * FROM demo_actions'), [])
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})

test('主动选择 AI 后显示费用和外发范围，澄清和无效响应保留输入，回放与历史复用不重复付费', async (t) => {
  const at = '2026-12-16T10:00:00+08:00'
  const sample = {
    name: '测试门槛',
    initialState: {
      startAt: at,
      openingStock: 5,
      users: [
        { userId: 'U1', isMember: true },
        { userId: 'U2', isMember: true },
      ],
    },
    events: [
      {
        type: 'order.paid',
        eventId: 'A',
        userId: 'U1',
        orderId: 'O1',
        paidAmountFen: 9999,
        occurredAt: at,
      },
      {
        type: 'order.paid',
        eventId: 'B',
        userId: 'U2',
        orderId: 'O2',
        paidAmountFen: 10000,
        occurredAt: at,
      },
    ],
    expected: [
      { eventId: 'A', userId: 'U1', orderId: 'O1', couponsFen: [], points: 0, sms: 0 },
      { eventId: 'B', userId: 'U2', orderId: 'O2', couponsFen: [3000], points: 0, sms: 0 },
    ],
  }

  const prompts = []
  const outputs = [
    { questions: ['请确认券面额'] },
    {},
    {
      scenes: [
        {
          sample,
          purpose: '差一分应拦截，满额发券',
          basis: '发一张 30 元券',
          angles: ['金额边界'],
        },
      ],
    },
  ]
  const { page, click, see, rules, db, button } = await open(t, (body, frame) => {
    prompts.push(JSON.parse(body.messages.at(-1).content))
    frame({
      choices: [{ delta: { content: JSON.stringify(outputs.shift()) }, finish_reason: 'stop' }],
    })
  })
  assert.equal(prompts.length, 0)
  await click('AI 生成')
  await page.getByText(/规则、检查要求及必要的流程结构.*本地模型.*费用/).waitFor()
  await click('自定义')
  await page.getByLabel('自定义数量').fill('1')
  const focus = page.getByLabel('重点检查')
  await focus.fill('请核对差一分是否达标')
  assert.equal(prompts.length, 0)
  await click('生成测试场景')
  await page.getByRole('alert').filter({ hasText: '请确认券面额' }).waitFor()
  const changed = c.rewardBrief.replace('20 元券', '30 元券')
  await rules.fill(changed)
  await click('生成测试场景')
  await page.getByRole('alert').filter({ hasText: '场景格式' }).waitFor()
  assert.equal(await rules.inputValue(), changed)
  assert.equal(await focus.inputValue(), '请核对差一分是否达标')
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_sets'), [])
  await click('生成测试场景')
  await see('选中 1 个场景，共 2 笔事件')
  assert.equal(prompts.length, 3)
  assert.equal(prompts.at(-1).rehearsal.count, 1)
  assert.equal(prompts.at(-1).rule, changed)
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
  await click('按原依据预演')
  await see('1 个偏差')
  await click('预演记录')
  await button('回放').first().click()
  await see('只读回放')
  await click('历史场景')
  await click('使用这组场景')
  await see('选中 1 个场景，共 2 笔事件')
  await click('按原依据预演')
  await see('1 个偏差')
  const runs = await db.query(
    'SELECT s.scenes FROM rehearsal_runs r JOIN rehearsal_sets s ON s.id=r.set_version_id',
  )
  assert.equal(runs.length, 2)
  for (const row of runs) assert.deepEqual(row.scenes[0].sample.expected[1].couponsFen, [3000])
  assert.equal(prompts.length, 3)
})

test('本地核对范围不足时先预览与取消，追加只计算新场景，人工调整不丢失', async (t) => {
  const { page, click, see, db, button } = await open(t)
  await page.setViewportSize({ width: 1366, height: 768 })
  await click('自定义')
  const count = page.getByLabel('自定义数量')
  await count.fill('21')
  assert.ok(await button('生成测试场景').isDisabled())
  await count.fill('1')
  await page.getByText(/按当前数量可能遗漏/).waitFor()
  await click('10')
  await click('生成测试场景')
  const preview = page.getByRole('dialog', { name: '核对生成结果' })
  await preview.getByText(/生成 7 个，另 3 个未生成/).waitFor()
  await preview
    .getByText(/依据.*会员单笔实付满 100 元/)
    .first()
    .waitFor()
  assert.equal(await preview.locator('pre').count(), 0)
  await preview.getByRole('button', { name: '取消' }).click()
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_sets'), [])
  await click('推荐 6')
  await click('生成测试场景')
  await see('选中 6 个场景，共 8 笔事件')
  await click('编辑 只剩一张券')
  const edit = page.getByRole('dialog', { name: '编辑场景' })
  await edit.getByLabel('初始库存').fill('2')
  await edit.getByLabel(/已重新核对预期/).check()
  await click('保存场景')
  await page.getByRole('row').filter({ hasText: '人工调整' }).waitFor()
  await click('补充生成')
  await click('自定义')
  await count.fill('1')
  await page.getByLabel('重点检查').fill('同日复购')
  await click('生成补充场景')
  await preview.getByText('同日复购', { exact: true }).waitFor()
  await click('确认补充')
  await see('选中 7 个场景，共 10 笔事件')
  await click('开始预演')
  await see('1 个偏差')
  await page
    .getByText(/只剩一张券/)
    .first()
    .waitFor()
  const [result] = await db.query('SELECT results FROM rehearsal_runs')
  assert.deepEqual(
    result.results.filter((r) => r.status === 'different').map((r) => r.sceneId),
    ['last-coupon'],
  )
})

test('停止后保留重点和已有草稿，迟到响应不产生场景或运行', async (t) => {
  const wait = Promise.withResolvers()
  const started = Promise.withResolvers()
  const { page, click, see, db } = await open(t, async (_, frame) => {
    started.resolve()
    await wait.promise
    frame({
      choices: [
        {
          delta: { content: JSON.stringify({ questions: ['迟到的问题'] }) },
          finish_reason: 'stop',
        },
      ],
    })
  })
  await click('生成测试场景')
  await see('选中 6 个场景，共 8 笔事件')
  await click('补充生成')
  const focus = page.getByLabel('重点检查')
  await focus.fill('跨日复购')
  try {
    await click('AI 生成')
    await click('生成补充场景')
    await started.promise
    await click('停止生成')
    await page.getByRole('alert').filter({ hasText: '已停止' }).waitFor()
  } finally {
    wait.resolve()
  }
  assert.equal(await focus.inputValue(), '跨日复购')
  await click('返回场景')
  await see('选中 6 个场景，共 8 笔事件')
  assert.equal(await page.getByText('迟到的问题').count(), 0)
  assert.equal((await db.query('SELECT id FROM rehearsal_sets')).length, 1)
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
})

test('打开预演后先处理空白和触发不匹配原文，手工和历史仍可进入', async (t) => {
  const { rules, button, page, db } = await open(t)
  await rules.fill('')
  assert.ok(await button('生成测试场景').isDisabled())
  await rules.fill(
    '注册即发一张 20 元优惠券。72 小时后查询新订单，已支付则赠送 100 积分，否则发送一条优惠券提醒。',
  )
  await page.getByRole('alert').filter({ hasText: '触发方式' }).waitFor()
  assert.ok(await button('生成测试场景').isDisabled())
  assert.ok(await button('手动添加').isEnabled())
  assert.ok(await button('使用历史场景').isEnabled())
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
})

test('模型请求中断时保留本次规则和角度，不接受残缺结果，可切换本地继续', async (t) => {
  const { page, click, rules, see, button, db } = await open(t, () =>
    assert.fail('中断由浏览器模拟'),
  )
  const changed = c.rewardBrief.replace('100 元', '150 元')
  await rules.fill(changed)
  await click('AI 生成')
  await click('库存不足')
  await page.route('**/ai/sessions/*/messages', (route) =>
    route.fulfill({
      contentType: 'text/event-stream',
      body: 'data: {"type":"tool","text":"生成场景"}\n\n',
    }),
  )
  await click('生成测试场景')
  await page
    .getByRole('alert')
    .filter({ hasText: /中断|不完整/ })
    .waitFor()
  assert.equal(await rules.inputValue(), changed)
  assert.equal(await button('库存不足').getAttribute('aria-pressed'), 'false')
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_sets'), [])
  await click('本地生成')
  await click('5')
  await click('生成测试场景')
  await see('选中 5 个场景，共 6 笔事件')
  const scenes = (await db.query('SELECT scenes FROM rehearsal_sets'))[0].scenes
  assert.ok(scenes.some((s) => s.sample.events[0].paidAmountFen === 15000))
})

const temporary = c.rewardBrief.replace('100 元', '150 元')

async function pendingGeneration(t, append = false) {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const fixture = await open(t, async (body, frame) => {
    const { rule } = JSON.parse(body.messages.at(-1).content)
    const { sample, angles, purpose } = c.generateScenes(
      rule,
      c.template('reward').definition,
      {
        mode: 'new',
        count: 1,
        angles: ['金额边界'],
        focus: '恰好满额',
      },
    ).scenes[0]
    sample.name = '过期的候选'
    started.resolve()
    await release.promise
    const content = JSON.stringify({ scenes: [{ sample, angles, purpose, basis: rule }] })
    frame({ choices: [{ delta: { content }, finish_reason: 'stop' }] })
  })
  const { rules, page, click, see, button } = fixture
  if (append) {
    await click('生成测试场景')
    await see('选中 6 个场景，共 8 笔事件')
    await click('补充生成')
  } else await rules.fill(temporary)
  const focus = page.getByLabel('重点检查')
  await focus.fill('恰好满额时是否发券')
  await click('自定义')
  await page.getByLabel('自定义数量').fill('1')
  await click('库存不足')
  await click('AI 生成')
  await click(append ? '生成补充场景' : '生成测试场景')
  await button('停止生成').waitFor()
  await started.promise
  async function checkInputs() {
    assert.equal(await rules.inputValue(), temporary)
    assert.equal(await focus.inputValue(), '恰好满额时是否发券')
    assert.equal(await page.getByLabel('自定义数量').inputValue(), '1')
    assert.equal(await button('库存不足').getAttribute('aria-pressed'), 'false')
    assert.equal(await page.getByText('过期的候选').count(), 0)
  }
  return { ...fixture, release: release.resolve, checkInputs }
}

async function checkCancelled(api) {
  for (let i = 0; i < 50; i++) {
    const calls = await api('ai/calls')
    if (calls[0]?.status === 'cancelled') {
      assert.equal(calls.length, 1)
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  assert.fail('关闭或切换画布后未取消生成')
}

test('补充生成中关闭面板会取消请求，重新打开仍可继续核对原场景组', async (t) => {
  const { click, api, see, db, release, button } = await pendingGeneration(t, true)
  const before = await db.query('SELECT id,scenes FROM rehearsal_sets')
  assert.equal(before.length, 1)
  try {
    await click('关闭活动预演')
    assert.ok(await button('活动预演').evaluate((el) => el === document.activeElement))
    await checkCancelled(api)
  } finally {
    release()
  }
  await click('活动预演')
  await click('继续核对')
  await see('选中 6 个场景，共 8 笔事件')
  assert.deepEqual(await db.query('SELECT id,scenes FROM rehearsal_sets'), before)
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
})

test('另一页面更新草稿后丢弃过期生成，重试不再付费并保留规则、数量、角度和检查重点', async (t) => {
  const { page, api, saved, db, click, release, checkInputs } = await pendingGeneration(t)
  const path = 'workflows/' + saved.id
  try {
    await api(
      path + '/draft',
      {
        baseRevision: saved.revision,
        title: saved.title,
        brief: '另一页面保存的规则',
        document: saved.document,
      },
      'operator',
      'PUT',
    )
  } finally {
    release()
  }
  await page.getByRole('alert').filter({ hasText: '草稿修订已变化' }).waitFor()
  await checkInputs()
  await click('生成测试场景')
  await page.getByRole('alert').filter({ hasText: '活动修订已变化' }).waitFor()
  await checkInputs()
  assert.equal((await api(path)).brief, '另一页面保存的规则')
  assert.equal((await api('ai/calls')).length, 1)
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_sets'), [])
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
})

test('生成期间导入新画布取消旧请求，切换模板后保留原文并重新核对触发方式', async (t) => {
  const { page, api, saved, db, button, rules, click, release, checkInputs } =
    await pendingGeneration(t)
  const imported = c.template('reward')
  imported.definition.nodes
    .find((n) => n.type === 'condition')
    .config.when.rules.push({ field: 'user.level', operator: 'gte', value: 3 })
  try {
    const chooser = page.waitForEvent('filechooser')
    await click('导入')
    await (
      await chooser
    ).setFiles({
      name: '等级门槛.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(imported)),
    })
    await click('应用到画布')
    await page.getByRole('alert').filter({ hasText: '活动内容已变化' }).waitFor()
    await checkCancelled(api)
  } finally {
    release()
  }
  await checkInputs()
  await button('等级边界').waitFor()
  await button('推荐 12').waitFor()
  await rules.fill(c.rewardBrief)
  await button('推荐 9').waitFor()
  await click('使用模板')
  await click('新用户注册转化')
  await click('应用到画布')
  await page.getByRole('alert').filter({ hasText: '触发方式' }).waitFor()
  assert.equal(await rules.inputValue(), c.rewardBrief)
  assert.ok(await button('生成测试场景').isDisabled())
  assert.ok(await button('手动添加').isEnabled())
  await rules.fill(
    '注册即发一张 20 元优惠券。72 小时后查询新订单，已支付则赠送 100 积分，否则发送一条优惠券提醒。',
  )
  await button('推荐 5').waitFor()
  await button('时间边界').waitFor()
  assert.equal(await button('金额边界').count(), 0)
  assert.ok(await button('生成测试场景').isEnabled())
  assert.equal((await api('ai/calls')).length, 1)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_sets'), [])
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
})

test('补充场景时 AI 会话失去访问权限，清除显示中的私有内容', async (t) => {
  const { page, click, see } = await open(t, () => {})
  page.setDefaultTimeout(4500)
  const hidden = () => page.locator('.lab').waitFor({ state: 'hidden' })
  await click('生成测试场景')
  await see('选中 6 个场景，共 8 笔事件')
  await page.route('**/api/ai/sessions', (r) => r.fulfill({ status: 403 }), { times: 1 })
  await click('补充生成')
  await hidden()
  await click('活动预演')
  await click('AI 生成')
  await page.route('**/api/ai/sessions/*/messages', (r) => r.fulfill({ status: 404 }), {
    times: 1,
  })
  await click('生成测试场景')
  await hidden()
})
