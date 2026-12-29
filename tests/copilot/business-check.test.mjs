import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { contracts as c, lab } from './fixture.mjs'
import { candidate, controlledOnline } from '../preflight-fixture.mjs'

async function open(t, reply, brief = '') {
  const prompts = reply ? controlledOnline(t, reply) : []
  const fixture = await lab(t, {
    modelGateway: reply && { provider: 'deepseek', model: 'deepseek-flash' },
  })
  const saved = await fixture.draft(c.template('reward'), brief)
  const page = await fixture.browser(saved.id, 'operator', 'workflows/' + saved.id)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const see = (text) => page.getByText(text, { exact: true }).first().waitFor()
  const panel = page.getByRole('region', { name: '活动预演' })
  const useHistory = async () => {
    const name = '未达门槛'
    const sourceDefinition = saved.document.definition
    const { initialState, events } = candidate(sourceDefinition, 9000).sample
    await fixture.api('rehearsals/sets', {
      workflowId: saved.id,
      requestId: crypto.randomUUID(),
      name: '门槛核对',
      brief: '',
      sourceDefinition,
      scenes: [
        {
          id: 'below',
          name,
          purpose: '低于门槛是否奖励积分',
          origin: '人工录入',
          angles: ['金额边界'],
          sample: { name, initialState, events },
        },
      ],
    })
    await button('从历史场景选择').press('Enter')
    await click('使用这组场景')
    await see('选中 1 个场景，共 1 笔事件')
  }
  await click('活动预演')
  await see('根据当前流程生成用例')
  assert.equal(
    await panel.getByLabel(/活动规则原文|仿真用例|重点检查|用例数量|自定义数量/).count(),
    0,
  )
  assert.equal(
    await panel
      .getByRole('button', { name: /本地生成|AI 生成|金额边界|手动添加|自定义|^(5|10|20)$/ })
      .count(),
    0,
  )
  assert.equal(await panel.getByLabel('场景描述').inputValue(), '')
  return { ...fixture, page, panel, click, button, see, saved, prompts, useHistory }
}

test('无模型可选择历史场景并修改积分预期，独立判定，原样复测与回放', async (t) => {
  const { page, panel, click, see, db, api, saved, button, useHistory } = await open(t)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByText(/在线生成不可用/).waitFor()
  assert.ok(await button('生成用例').isDisabled())
  await useHistory()
  await click('编辑 未达门槛')
  const edit = page.getByRole('dialog', { name: '编辑场景' })
  await edit.getByLabel('设定预期').check()
  await edit.getByLabel('预期积分').fill('-1')
  await click('保存场景')
  await edit.getByRole('alert').waitFor()
  await edit.getByLabel('预期积分').fill('35')
  await edit.getByLabel('入账次数').fill('1')
  await click('保存场景')
  await edit.waitFor({ state: 'hidden' })
  await panel.getByRole('row').filter({ hasText: '35 积分' }).waitFor()
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
  await click('执行用例（1）')
  await panel.locator('.rhResult').filter({ hasText: '失败' }).waitFor()
  await click('全部重新预演')
  await panel.and(page.locator('[aria-busy=false]')).waitFor()
  await click('预演记录')
  await button('回放').nth(1).waitFor()
  const runs = await db.query(
    'SELECT r.results,r.scene_ids,s.scenes FROM rehearsal_runs r JOIN rehearsal_sets s ON s.id=r.set_version_id',
  )
  assert.equal(runs.length, 2)
  assert.deepEqual(runs[0].scenes, runs[1].scenes)
  assert.deepEqual(runs[0].scene_ids, runs[1].scene_ids)
  for (const { results, scenes } of runs) {
    const [wrong] = results
    assert.equal(wrong.verdict, 'failed')
    assert.equal(wrong.assertions[0].actual.points, 0)
    assert.equal(scenes.find((s) => s.id === wrong.sceneId).sample.expected[0].points, 35)
  }
  await button('回放').last().click()
  await see('只读回放')
  await panel.locator('.rhResult').filter({ hasText: '失败' }).waitFor()
  assert.equal(await page.getByRole('button', { name: /预审/ }).count(), 0)
  assert.deepEqual(await api('ai/calls'), [])
  assert.deepEqual(await db.query('SELECT id FROM executions'), [])
  assert.deepEqual(await db.query('SELECT * FROM demo_actions'), [])
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})

test('不填描述直接生成，在线请求取未保存的画布并脱敏，执行和历史复测不重复调用', async (t) => {
  const { page, click, see, panel, db, button, saved, api, prompts } = await open(
    t,
    (ctx) => ({ scenes: [candidate(ctx, 15000)] }),
    '私有说明，仍以一百元为门槛',
  )
  await page.getByLabel('判断值').last().fill('150')
  await page.getByLabel('比较方式').last().selectOption('gt')
  await panel.getByText(/在线 AI .*可能产生费用/).click()
  assert.match(await panel.innerText(), /不发送活动说明、消息正文/)
  assert.equal(prompts.length, 0)
  await click('生成用例')
  await see('选中 1 个场景，共 1 笔事件')
  await see('已生成 1 / 10 个')
  assert.equal(prompts.length, 3)
  for (const { messages } of prompts) {
    const payload = messages.at(-1).content
    assert.doesNotMatch(payload, /私有说明|一百元/)
    assert.match(payload, /15000/)
  }
  const row = panel.getByRole('row').filter({ hasText: '会员支付 150 元' })
  assert.match(await row.innerText(), /不发放/)
  assert.match(await row.innerText(), /待确认/)
  assert.match(await row.innerText(), /流程规则/)
  await click('会员支付 150 元')
  await panel.locator('.rhSceneDetail').filter({ hasText: '检查支付门槛' }).waitFor()
  await see('待确认 · 本次购买是否应当发券？')
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
  const run = async () => {
    await click('执行用例（1）')
    await panel.locator('.rhResult').filter({ hasText: '潜在风险 · 待确认' }).waitFor()
    await click('详情')
    await button('去确认').waitFor()
  }
  await run()
  await click('预演记录')
  await button('回放').first().click()
  await see('只读回放')
  await click('历史场景')
  await click('使用这组场景')
  await see('选中 1 个场景，共 1 笔事件')
  await run()
  const runs = await db.query(
    'SELECT s.scenes,r.results,r.set_version_id FROM rehearsal_runs r JOIN rehearsal_sets s ON s.id=r.set_version_id',
  )
  assert.equal(runs.length, 2)
  assert.equal(runs[0].set_version_id, runs[1].set_version_id)
  for (const { scenes, results } of runs) {
    assert.deepEqual(scenes[0].sample.expected[0].couponsFen, [])
    assert.equal(results[0].verdict, 'risk')
    assert.deepEqual(results[0].state.actions, [])
  }
  assert.equal(prompts.length, 3)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})

test('补充只计算新场景，取消预览不写入、确认后保留人工调整', async (t) => {
  const { page, click, see, db, useHistory, prompts } = await open(t, (ctx) => ({
    scenes: [candidate(ctx, 9999)],
  }))
  await page.setViewportSize({ width: 1366, height: 768 })
  await useHistory()
  await click('编辑 未达门槛')
  const dialog = page.getByRole('dialog', { name: '编辑场景' })
  await dialog.getByLabel('场景名称').fill('人工调整过的场景')
  await dialog.getByLabel('检查目的').fill('手动设置的门槛')
  await dialog.getByLabel('实付（元）').fill('123')
  await click('保存场景')
  await page.getByText(/第 2 版 · 已保存/).waitFor()
  const versions = () => db.query('SELECT id,scenes FROM rehearsal_sets ORDER BY version DESC')
  const before = await versions()
  assert.equal(before.length, 2)
  assert.equal(before[0].scenes[0].sample.events[0].paidAmountFen, 12300)
  const supplement = async () => {
    await click('补充场景')
    await click('生成补充场景')
    await see('查看新增场景')
    await see('已生成 1 / 10 个')
    await see('会员支付 99.99 元')
  }
  await supplement()
  await click('取消')
  await see('选中 1 个场景，共 1 笔事件')
  assert.deepEqual(await versions(), before)
  await supplement()
  await click('确认补充')
  await see('选中 2 个场景，共 2 笔事件')
  await page.getByText(/第 3 版 · 已保存/).waitFor()
  const [{ scenes }] = await versions()
  assert.deepEqual(scenes[0], before[0].scenes[0])
  assert.equal(scenes[1].sample.events[0].paidAmountFen, 9999)
  assert.equal(prompts.length, 6)
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
})

test('空白说明不阻止生成，错误响应不写入场景，可重试或选择历史', async (t) => {
  const { button, panel, click, db } = await open(t, () => ({ scenes: [{}] }))
  await click('生成用例')
  await panel.getByRole('alert').waitFor()
  assert.equal(await panel.getByLabel('场景描述').inputValue(), '')
  assert.ok(await button('生成用例').isEnabled())
  assert.equal(await button('手动添加').count(), 0)
  assert.ok(await button('从历史场景选择').isEnabled())
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_sets'), [])
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
})

test('模型请求中断时保留描述，拒绝残缺结果且不切换本地生成，允许重试', async (t) => {
  const { page, click, panel, see, prompts, db } = await open(t, (ctx) => ({
    scenes: [candidate(ctx)],
  }))
  const description = panel.getByLabel('场景描述')
  await description.fill('同一会员跨日支付两次')
  await page.route(
    '**/ai/sessions/*/messages',
    (route) =>
      route.fulfill({
        contentType: 'text/event-stream',
        body: 'data: {"type":"tool","text":"生成场景"}\n\n',
      }),
    { times: 1 },
  )
  await click('生成用例')
  await panel
    .getByRole('alert')
    .filter({ hasText: /中断|不完整|没有收到有效/ })
    .waitFor()
  assert.equal(await description.inputValue(), '同一会员跨日支付两次')
  assert.equal(prompts.length, 0)
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_sets'), [])
  await description.clear()
  await click('生成用例')
  await see('选中 1 个场景，共 1 笔事件')
  assert.equal(prompts.length, 3)
})

async function pendingGeneration(t, append = false) {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const fixture = await open(t, async (ctx, _, signal) => {
    started.resolve()
    await Promise.race([
      release.promise,
      new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true })),
    ])
    const result = candidate(ctx)
    result.sample.name = '过期的候选'
    return { scenes: [result] }
  })
  const { page, click, useHistory, button } = fixture
  if (append) {
    await useHistory()
    await click('补充场景')
  }
  const description = page.getByLabel('场景描述')
  await description.fill('会员恰好达到支付门槛')
  await click(append ? '生成补充场景' : '生成用例')
  await button('停止生成').waitFor()
  await Promise.race([
    started.promise,
    wait(5000, null, { ref: false }).then(() => assert.fail('模型请求未到达')),
  ])
  async function checkInputs() {
    assert.equal(await description.inputValue(), '会员恰好达到支付门槛')
    assert.equal(await page.getByText('过期的候选').count(), 0)
  }
  return { ...fixture, release: release.resolve, checkInputs }
}

async function checkCancelled(api) {
  for (let i = 0; i < 80; i++) {
    const calls = await api('ai/calls')
    if (calls[0]?.status === 'cancelled') {
      assert.equal(calls.length, 1)
      return
    }
    await wait(50)
  }
  assert.fail('停止或切换画布后未取消生成')
}

test('主动停止补充生成后保留描述和已有场景，迟到响应不产生场景或运行', async (t) => {
  const { page, click, see, db, api, release, checkInputs } = await pendingGeneration(t, true)
  try {
    await click('停止生成')
    await page.getByRole('alert').filter({ hasText: '已停止' }).waitFor()
    await checkCancelled(api)
  } finally {
    release()
  }
  await checkInputs()
  await click('返回场景')
  await see('选中 1 个场景，共 1 笔事件')
  const sets = await db.query('SELECT scenes FROM rehearsal_sets')
  assert.equal(sets.length, 1)
  assert.equal(sets[0].scenes[0].name, '未达门槛')
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
})

test('补充生成中关闭面板会取消请求，重新打开仍可继续查看原场景组', async (t) => {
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
  await click('继续查看场景')
  await see('选中 1 个场景，共 1 笔事件')
  assert.deepEqual(await db.query('SELECT id,scenes FROM rehearsal_sets'), before)
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
})

test('另一页面更新草稿后丢弃过期生成，重试不再付费并保留描述', async (t) => {
  const { page, api, saved, db, click, release, checkInputs, prompts } =
    await pendingGeneration(t)
  const path = 'workflows/' + saved.id
  try {
    await api(
      path + '/draft',
      {
        baseRevision: saved.revision,
        title: saved.title,
        brief: '另一页面保存的说明',
        document: saved.document,
      },
      'operator',
      'PUT',
    )
  } finally {
    release()
  }
  await page
    .getByRole('alert')
    .filter({ hasText: /修订.*已变化/ })
    .waitFor()
  await checkInputs()
  await click('生成用例')
  await page
    .getByRole('alert')
    .filter({ hasText: /修订.*已变化|重新核对修订/ })
    .waitFor()
  await checkInputs()
  assert.equal((await api(path)).brief, '另一页面保存的说明')
  assert.equal((await api('ai/calls')).length, 1)
  assert.equal(prompts.length, 1)
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_sets'), [])
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
})

test('生成期间导入新画布取消旧请求，切换模板后自动更新检查方向', async (t) => {
  const { page, panel, api, saved, db, button, click, release, checkInputs } =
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
    await panel.getByRole('alert').filter({ hasText: '流程或场景版本已变化' }).waitFor()
    await checkCancelled(api)
  } finally {
    release()
  }
  await checkInputs()
  await panel.getByText('等级边界', { exact: true }).waitFor()
  await click('使用模板')
  await click('新用户注册转化')
  await click('应用到画布')
  await panel.getByText('时间边界', { exact: true }).waitFor()
  assert.equal(await panel.getByText('金额边界').count(), 0)
  assert.ok(await button('生成用例').isEnabled())
  assert.equal(await button('手动添加').count(), 0)
  assert.ok(await button('从历史场景选择').isEnabled())
  assert.equal((await api('ai/calls')).length, 1)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_sets'), [])
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
})

test('补充场景时 AI 会话失去访问权限，清除显示中的私有内容', async (t) => {
  const { page, click, useHistory } = await open(t, () => assert.fail('撤权不能调用模型'))
  page.setDefaultTimeout(4500)
  const hidden = () => page.locator('.lab').waitFor({ state: 'hidden' })
  await useHistory()
  await page.route('**/api/ai/sessions', (r) => r.fulfill({ status: 403 }), { times: 1 })
  await click('补充场景')
  await hidden()
  await click('活动预演')
  await page.route('**/api/ai/sessions/*/messages', (r) => r.fulfill({ status: 404 }), {
    times: 1,
  })
  await click('生成用例')
  await hidden()
})
