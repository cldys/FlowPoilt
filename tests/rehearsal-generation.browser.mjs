import assert from 'node:assert/strict'
import test from 'node:test'
import { candidate, controlledOnline } from './preflight-fixture.mjs'
import { lab, contracts as c } from './copilot/fixture.mjs'

const startAt = '2026-12-16T10:00:00+08:00'
function recall(name, lastLogin) {
  return {
    id: crypto.randomUUID(),
    origin: 'AI · 测试',
    name,
    targetNodeId: 'dormant',
    purpose: '核对登录时间边界',
    expectationSource: 'ai',
    angles: ['时间边界'],
    check: 'business',
    sample: {
      name,
      initialState: {
        startAt,
        openingStock: 10,
        users: [{ userId: 'U1', isMember: true, lastLogin }],
      },
      expected: [
        {
          eventId: 'E1',
          userId: 'U1',
          couponsFen: [],
          points: 0,
          sms: Date.parse(startAt) - Date.parse(lastLogin) > 30 * 86400000 ? 1 : 0,
        },
      ],
      events: [{ eventId: 'E1', type: 'manual', userId: 'U1', occurredAt: startAt }],
    },
  }
}
const examples = [
  recall('恰好 30 天未登录', '2026-11-16T10:00:00+08:00'),
  recall('超过 30 天一秒', '2026-11-16T09:59:59+08:00'),
]
const frames = (...events) => ({
  status: 200,
  contentType: 'text/event-stream',
  body: events.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join(''),
})
async function prepare(t, online = true) {
  const f = await lab(t)
  const saved = await f.draft(c.template('recall'), '')
  const p = await f.browser(saved.id, 'operator', 'workflows/' + saved.id)
  p.setDefaultTimeout(4500)
  const errors = []
  p.on('pageerror', (err) => errors.push(err.message))
  t.after(() => assert.deepEqual(errors, []))
  const button = (name) => p.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const calls = []
  if (online)
    await p.route('**/api/ai/sessions', async (route) => {
      const response = await route.fetch()
      await route.fulfill({
        response,
        json: {
          ...(await response.json()),
          online: true,
          available: true,
          modelLabel: 'DeepSeek · 测试',
        },
      })
    })
  await p.route('**/api/ai/sessions/*/messages', async (route) => {
    const input = route.request().postDataJSON()
    calls.push(input)
    const generation = {
      requested: input.rehearsal.count,
      duplicates: 1,
      invalid: 0,
      missing: ['复查后回访'],
      batches: 1,
      notice: '已剔除 1 个重复场景',
    }
    const scenes =
      input.rehearsal.mode === 'new'
        ? examples
        : [
            recall(
              input.rehearsal.mode === 'append' ? '补充登录' : '替换登录',
              '2026-11-16T10:00:01+08:00',
            ),
          ]
    await route.fulfill(frames({ type: 'done', scenes, generation }))
  })
  return { ...f, saved, p, calls, button, click }
}

test('PC 无原文只选数量，20 个目标只收到 2 个，丢失保存响应后可直接查看并仅重试保存', async (t) => {
  const { p, calls, button, click, db, saved } = await prepare(t)
  await p.setViewportSize({ width: 1280, height: 800 })
  await p.route(
    '**/api/rehearsals/sets',
    async (route) => {
      const response = await route.fetch()
      assert.equal(response.status(), 201)
      await route.abort()
    },
    { times: 1 },
  )
  await click('活动预演')
  await button('本次预演').waitFor()
  assert.equal(await p.getByLabel('活动规则原文').count(), 0)
  assert.equal(await p.getByLabel('重点检查').count(), 0)
  assert.equal(await button('10').getAttribute('aria-pressed'), 'true')
  await p.getByText(/最多调用 3 次/).waitFor()
  await click('自定义')
  await p.getByLabel('自定义数量').fill('1.5')
  assert.ok(await button('生成用例').isDisabled())
  await click('20')
  await p.getByText(/最多调用 5 次/).waitFor()
  assert.equal(calls.length, 0)
  await button('生成用例').press('Enter')
  await p
    .getByText(/已生成 2 .*20/)
    .first()
    .waitFor()
  await button('重试保存').waitFor()
  assert.equal(await p.getByText(/已保存的进度/).count(), 0)
  await p
    .getByText(/距上次登录 30 天/)
    .first()
    .waitFor()
  await p
    .getByText(/30 天 1 秒/)
    .first()
    .waitFor()
  await p
    .getByText(/12\/16 10:00:00.*手动触发/)
    .first()
    .waitFor()
  assert.equal(await p.getByRole('dialog').count(), 0)
  assert.equal(await p.locator('.lab').getByText(/库存/).count(), 0)
  await p.getByText('恰好 30 天未登录', { exact: true }).first().click()
  await p
    .getByText(/上次登录.*2026/)
    .first()
    .waitFor()
  assert.ok(await button('执行用例（2）').isDisabled())
  await click('关闭活动预演')
  await click('活动预演')
  await click('查看未保存场景')
  await click('重试保存')
  await button('补充场景').waitFor()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].rehearsal.version, 3)
  assert.equal(calls[0].rehearsal.count, 20)
  assert.deepEqual(calls[0].document, saved.document)
  const rows = await db.query('SELECT brief,scenes FROM rehearsal_sets')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].brief, '')
  assert.equal(rows[0].scenes.length, 2)
  assert.ok(await button('执行用例（2）').isEnabled())
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
  const rect = await button('执行用例（2）').boundingBox()
  assert.ok(rect.y + rect.height <= 800 && rect.x + rect.width <= 1280)
  await click('关闭活动预演')
  assert.ok(await button('活动预演').evaluate((el) => el === document.activeElement))
  await click('活动预演')
  await click('继续查看场景')
  assert.equal(await p.getByLabel('全选场景').isChecked(), true)
  await p.getByLabel('选择 超过 30 天一秒').uncheck()
  await click('补充场景')
  assert.equal(await p.getByLabel('自定义数量').inputValue(), '18')
  await click('生成补充场景')
  await click('确认补充')
  await button('执行用例（2）').waitFor()
  await click('补充登录')
  await click('重新生成 补充登录')
  await click('重新生成这一条')
  await click('确认替换')
  await p.getByLabel('选择 替换登录').waitFor()
  assert.equal(await p.getByLabel('选择 超过 30 天一秒').isChecked(), false)
  assert.equal(calls.length, 3)
  assert.ok(calls[1].rehearsal.setVersionId)
  assert.ok(calls[2].rehearsal.targetId)
})

test('生成成功但保存服务出错时，明确区分可用场景和保存状态', async (t) => {
  const { p, button, click, calls, db } = await prepare(t)
  await p.route('**/api/rehearsals/sets', (route) => route.fulfill({ status: 500 }), {
    times: 1,
  })
  await click('活动预演')
  await click('生成用例')
  await button('重试保存').waitFor()
  const alert = p.locator('.lab').getByRole('alert')
  assert.match(await alert.innerText(), /场景.*已保留/)
  assert.doesNotMatch(await alert.innerText(), /暂时无法完成操作|进度可在预演记录/)
  assert.equal(await button('执行用例（2）').isEnabled(), false)
  await click('重试保存')
  await button('补充场景').waitFor()
  assert.equal((await db.query('SELECT id FROM rehearsal_sets')).length, 1)
  assert.equal(calls.length, 1)
})

test('在线服务不可用时保留历史、手工入口', async (t) => {
  const { p, button, click } = await prepare(t, false)
  await click('活动预演')
  await p.getByText(/在线生成不可用/).waitFor()
  assert.ok(await button('生成用例').isDisabled())
  await click('手动添加')
  await p.getByRole('dialog').waitFor()
  assert.equal(await p.getByLabel('初始库存').count(), 0)
  await p.keyboard.press('Escape')
  await click('从历史场景选择')
  await p.getByText(/还没有历史场景/).waitFor()
})
test('在线模型已启用但缺少迁移时仍禁止生成', async (t) => {
  const { p, button, click, calls } = await prepare(t)
  await p.route('**/api/rehearsals/sets?*', (route) => route.fulfill({ status: 503 }))
  await click('活动预演')
  await p
    .getByText(/预演升级/)
    .first()
    .waitFor()
  assert.ok(await button('生成用例').isDisabled())
  assert.equal(calls.length, 0)
})

test('在线中断保留完整批次，失权清空，画布过期不保存迟到场景', async (t) => {
  const { p, click, button, db } = await prepare(t)
  const tool = { type: 'tool', text: '已校验 2 个场景', scenes: examples }
  await p.route(
    '**/api/ai/sessions/*/messages',
    (route) => route.fulfill(frames(tool, { type: 'error', text: '请求超时' })),
    { times: 1 },
  )
  await click('活动预演')
  await click('生成用例')
  await p
    .getByText(/请求超时/)
    .first()
    .waitFor()
  await button('执行用例（2）').waitFor()
  await click('新建场景组')
  await p.route(
    '**/api/ai/sessions/*/messages',
    (route) =>
      route.fulfill(frames(tool, { type: 'error', status: 409, text: '活动修订已变化' })),
    { times: 1 },
  )
  await click('生成用例')
  await p
    .getByText(/修订已变化/)
    .first()
    .waitFor()
  assert.equal(await p.getByLabel('选择 超过 30 天一秒').count(), 0)
  await p.route(
    '**/api/ai/sessions/*/messages',
    (route) => route.fulfill(frames(tool, { type: 'error', status: 403, text: '已撤权' })),
    { times: 1 },
  )
  await click('生成用例')
  await p.locator('.lab').waitFor({ state: 'hidden' })
  assert.equal((await db.query('SELECT id FROM rehearsal_sets')).length, 1)
})

test('PC 通过受控在线模型按未保存的画布生成，运营可复用场景，整组重跑不再调用模型', async (t) => {
  const prompts = controlledOnline(t, (context) => ({ scenes: [candidate(context)] }))
  const f = await lab(t, { modelGateway: { provider: 'deepseek', model: 'deepseek-flash' } })
  const saved = await f.draft(c.template('reward'), '')
  const p = await f.browser(saved.id, 'operator', 'workflows/' + saved.id)
  p.setDefaultTimeout(5000)
  const button = (name) => p.getByRole('button', { name, exact: true })
  await p.getByLabel('比较方式').last().selectOption('gt')
  await button('活动预演').click()
  await button('展开预演').click()
  await button('自定义').click()
  await p.getByLabel('自定义数量').fill('1')
  await p.getByText(/最多调用 2 次/).waitFor()
  assert.equal(prompts.length, 0)
  await button('生成用例').press('Enter')
  await p.getByLabel('选择 会员支付 100 元').waitFor()
  assert.equal(prompts.length, 1)
  const prompt = JSON.parse(prompts[0].messages.at(-1).content)
  assert.equal(
    prompt.nodes.find((n) => n.type === 'condition').config.when.rules[1].operator,
    'gt',
  )
  await button('补充场景').waitFor()
  const [{ scenes }] = await f.db.query('SELECT scenes FROM rehearsal_sets')
  assert.deepEqual(scenes[0].sample.expected[0].couponsFen, [])
  assert.equal(scenes[0].targetNodeId, 'condition')
  await button('执行用例（1）').click()
  await button('潜在风险').filter({ hasText: '潜在风险 1' }).waitFor()
  await p.getByText('潜在风险 · 待确认', { exact: true }).waitFor()
  await button('详情').click()
  await button('去确认').click()
  await button('符合预期').click()
  await p.getByText('通过 · 业务核对', { exact: true }).waitFor()
  await button('历史场景').click()
  await button('使用这组场景').click()
  await p
    .locator('.rhScenes')
    .getByText(/沿用已确认预期.*不发券/)
    .first()
    .waitFor()
  await button('执行用例（1）').click()
  await p.getByText('通过 · 业务核对', { exact: true }).waitFor()
  assert.equal(prompts.length, 1)
  assert.equal((await f.db.query('SELECT id FROM rehearsal_runs')).length, 2)
  assert.deepEqual(await f.db.query('SELECT * FROM demo_actions'), [])
  assert.deepEqual((await f.api('workflows/' + saved.id)).document, saved.document)
})

test('取消或修改画布时，已发请求的迟到响应不会替换场景', async (t) => {
  const { p, click, button, db } = await prepare(t)
  await click('活动预演')
  for (const stop of [true, false]) {
    const { promise, resolve } = Promise.withResolvers()
    const sent = Promise.withResolvers()
    await p.route(
      '**/api/ai/sessions/*/messages',
      async (route) => {
        sent.resolve()
        await promise
        await route.fulfill(frames({ type: 'done', scenes: examples }))
      },
      { times: 1 },
    )
    await click('生成用例')
    await sent.promise
    await button('停止生成').waitFor()
    if (stop) await click('停止生成')
    else await p.getByLabel('比较方式').last().selectOption('gte')
    resolve()
    await p.getByText(stop ? /已停止生成/ : /流程或场景版本已变化/).waitFor()
    assert.ok(await button('生成用例').isEnabled())
    assert.equal(await p.getByLabel('选择 超过 30 天一秒').count(), 0)
  }
  assert.deepEqual(await db.query('SELECT id FROM rehearsal_sets'), [])
})
