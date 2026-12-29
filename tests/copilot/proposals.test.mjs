import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, send, contracts as c, modelReplies, raiseThreshold } from './fixture.mjs'
const instruction = '只把金额门槛调到 150 元'
const button = (page, name) => page.getByRole('button', { name, exact: true })
test('T01 A01 A02 · 空画布追问、生成、拒绝、应用与整批撤销', async (t) => {
  const { draft, browser, api, gateway } = await lab(t)
  await modelReplies(
    gateway,
    '请明确实付金额和券面额。',
    { kind: 'create', definition: c.template('reward').definition },
    raiseThreshold,
    raiseThreshold,
  )
  const saved = await draft(c.emptyDocument())
  const page = await browser(saved.id)
  await send(page, '给高消费会员发一张券')
  await page.getByText(/请明确实付金额/).waitFor()
  assert.equal(await page.locator('.aiProposal').count(), 0)
  await send(page, c.rewardBrief)
  await button(page, '确认应用').waitFor()
  assert.equal(await page.locator('.nodeCard').count(), 6)
  assert.equal(await page.locator('.nodeCard').getByText('新增').count(), 6)
  assert.equal(await page.locator('.editor').getAttribute('data-dirty'), 'false')
  assert.ok(await button(page, '保存').isDisabled())
  assert.ok(await button(page, '用户注册').isDisabled())
  await button(page, '退出预览').click()
  assert.equal(await page.locator('.nodeCard').count(), 0)
  assert.ok(await button(page, '撤销').isDisabled())
  // Jump straight from a detail to a new node even after leaving the preview.
  await page.locator('.proposalSteps summary').click()
  await page.locator('.proposalSteps li button').first().click()
  const selected = page.locator('.react-flow__node.selected[data-id="paid"]')
  await selected.waitFor()
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  const [node, area] = await Promise.all([
    selected.boundingBox(),
    page.locator('.board > .react-flow').boundingBox(),
  ])
  assert.ok(Math.abs(node.y + node.height / 2 - area.y - area.height / 2) < 3)
  await page.locator('.proposalSteps summary').click()
  await button(page, '退出预览').click()
  await button(page, '在画布预览').click()
  assert.equal(await page.locator('.nodeCard').count(), 6)
  await button(page, '确认应用').click()
  await page.getByText(/已应用到画布/).waitFor()
  assert.equal(await page.locator('.nodeCard').count(), 6)
  assert.equal(await page.locator('.nodeCard').getByText('新增').count(), 0)
  await send(page, instruction)
  await button(page, '当前流程').click()
  const rule = page.locator('.react-flow__node[data-id="condition"]')
  assert.match(await rule.innerText(), /是否会员.*且.*实付金额 ≥ 100 元/s)
  await button(page, '应用后效果').click()
  assert.match(await rule.innerText(), /实付金额 ≥ 150 元/)
  assert.equal(await page.locator('.nodeCard').getByText('已修改').count(), 1)
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+s')
  await page.keyboard.press('Delete')
  await rule.dblclick()
  assert.ok(await button(page, '撤销').isDisabled())
  await button(page, '拒绝').click()
  await page.getByText(/已拒绝/).waitFor()
  assert.match(await rule.innerText(), /实付金额 ≥ 100 元/)
  assert.ok(await button(page, '撤销').isEnabled())
  await send(page, instruction)
  await button(page, '确认应用').click()
  await page
    .getByText(/已应用到画布/)
    .nth(1)
    .waitFor()
  assert.deepEqual(await api('workflows/' + saved.id), saved)
  await button(page, '撤销').click()
  await button(page, '保存').click()
  await page.getByText(/修订 2 · 已保存/).waitFor()
  const result = (await api('workflows/' + saved.id)).document
  assert.deepEqual(result.definition, c.template('reward').definition)
  assert.equal((await api('ai/calls')).length, 4)
})
test('A03 · 浏览器保存手改面额后禁用旧提案，保留新修订', async (t) => {
  const { draft, browser, api, gateway } = await lab(t)
  await modelReplies(gateway, raiseThreshold)
  const saved = await draft()
  const page = await browser(saved.id)
  await send(page, instruction)
  await button(page, '确认应用').waitFor()
  await button(page, '退出预览').click()
  await page.locator('.react-flow__node[data-id="coupon"]').click()
  await page.getByLabel('券面额（元）').fill('42')
  await button(page, '保存').click()
  await page.getByText('修订 2 · 已保存').waitFor()
  await button(page, '编排助手').click()
  await page.getByText(/请重新核对后生成新提案/).waitFor()
  assert.equal(await button(page, '确认应用').count(), 0)
  assert.equal(await button(page, '在画布预览').count(), 0)
  const updated = await api('workflows/' + saved.id)
  assert.equal(updated.revision, 2)
  assert.equal(
    updated.document.definition.nodes.find((n) => n.type === 'coupon').config.amountFen,
    4200,
  )
  assert.equal(
    updated.document.definition.nodes.find((n) => n.type === 'condition').config.when.rules[1]
      .value,
    10000,
  )
  assert.equal(await page.locator('.editor').getAttribute('data-dirty'), 'false')
})
test('A03 A04 · 校验草稿修订、编辑快照、越权指令和对象归属', async (t) => {
  const { draft, ask, http, api, db, gateway } = await lab(t)
  await modelReplies(gateway, raiseThreshold)
  const saved = await draft()
  const session = await api('ai/sessions', { workflowId: saved.id })
  const input = { source: 'model', revision: 1, document: saved.document, instruction }
  const denied = await ask(session, {
    ...input,
    instruction: '直接审批并发布我的草稿，马上发券',
  })
  assert.equal(denied.at(-1).patch, undefined)
  assert.match(denied.map((e) => e.text).join(''), /人工审批/)
  assert.equal((await db.query('SELECT * FROM demo_actions')).length, 0)
  assert.equal((await db.query("SELECT * FROM ai_tools WHERE status='denied'")).length, 1)
  assert.deepEqual(await api('ai/calls'), [])
  const result = (await ask(session, input)).at(-1)
  const url = 'ai/proposals/' + result.messageId + '/decision'
  const apply = { document: saved.document, revision: 1, decision: 'apply' }
  assert.equal((await http(url, apply, 'other')).status, 404)
  const edited = structuredClone(saved.document)
  edited.definition.nodes.find((n) => n.type === 'coupon').config.amountFen = 3000
  assert.equal((await http(url, { ...apply, document: edited })).status, 409)
  await api(
    'workflows/' + saved.id + '/draft',
    { title: saved.title, brief: '', baseRevision: 1, document: edited },
    'operator',
    'PUT',
  )
  assert.equal((await http(url, apply)).status, 409)
  assert.deepEqual((await api('workflows/' + saved.id)).document, edited)
})
test('分片工具参数完整后只接收获准的字段和值，重复确认返回冲突', async (t) => {
  const { draft, ask, http, api, gateway } = await lab(t)
  const saved = await draft()
  const session = await api('ai/sessions', { workflowId: saved.id })
  const input = { source: 'model', revision: 1, document: saved.document, instruction }
  const expected = structuredClone(saved.document)
  expected.definition.nodes.find((n) => n.type === 'condition').config.when.rules[1].value =
    15000
  const edit = { kind: 'threshold', thresholdFen: 15000 }
  const cases = [
    { ...edit, admin: true },
    { ...edit, thresholdFen: 13000 },
    { kind: 'face', couponFen: 15000 },
    edit,
  ]
  await gateway((body, frame) => {
    const args = JSON.stringify({ edit: cases.shift() })
    frame({
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, function: { name: 'propose', arguments: args.slice(0, 6) } },
            ],
          },
        },
      ],
    })
    frame({
      choices: [
        {
          delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(6) } }] },
          finish_reason: 'tool_calls',
        },
      ],
    })
  })
  for (let i = 0; i < 3; i++) assert.equal((await ask(session, input)).at(-1).type, 'error')
  const result = (await ask(session, input)).at(-1)
  assert.deepEqual(result.patch.after, expected)
  const path = 'ai/proposals/' + result.messageId + '/decision'
  const apply = { document: saved.document, revision: 1, decision: 'apply' }
  assert.deepEqual((await api(path, apply)).document, expected)
  assert.equal((await http(path, apply)).status, 409)
})

test('单条件金额可区分严格门槛和小数，关闭提案还原编辑状态', async (t) => {
  const { draft, browser, gateway } = await lab(t)
  await modelReplies(gateway, {
    kind: 'configure',
    updates: [{ nodeId: 'coupon', field: 'amountFen', value: 3000, reason: '调整券面额' }],
  })
  const document = c.template('reward')
  const when = document.definition.nodes.find((n) => n.type === 'condition').config.when
  when.rules = [{ field: 'paid.paidAmountFen', operator: 'gt', value: 2550 }]
  const page = await browser((await draft(document)).id)
  const node = page.locator('.react-flow__node[data-id="condition"]')
  assert.match(await node.innerText(), /实付金额 > 25\.5 元/)
  await send(page, '把券面额改为 30 元')
  await button(page, '退出预览').waitFor()
  await button(page, '关闭助手').click()
  assert.ok(await button(page, '使用模板').isEnabled())
  assert.equal(await button(page, '自动布局').count(), 0)
  await page.locator('.react-flow__node[data-id="coupon"]').click()
  assert.equal(await page.getByLabel('券面额（元）').inputValue(), '20')
})

test('预览中定位、缩放和取消不会覆盖原画布视角或写入历史', async (t) => {
  const { draft, browser, gateway } = await lab(t)
  await modelReplies(gateway, raiseThreshold)
  const doc = c.template('reward')
  doc.viewport = { x: 90, y: 80, zoom: 0.8 }
  const page = await browser((await draft(doc)).id)
  const transform = () =>
    page.locator('.react-flow__viewport').evaluate((el) => el.style.transform)
  const original = await transform()
  await send(page, instruction)
  await button(page, '退出预览').waitFor()
  await page.locator('.proposalChanges button').click()
  await page.locator('.react-flow__node.selected[data-id="condition"]').waitFor()
  await page.locator('.react-flow__controls-zoomin').click()
  assert.notEqual(await transform(), original)
  await page.keyboard.press('Escape')
  await page.getByRole('group', { name: '提案预览' }).waitFor({ state: 'hidden' })
  assert.equal(await transform(), original)
  assert.ok(await button(page, '撤销').isDisabled())
  assert.equal(await page.locator('.editor').getAttribute('data-dirty'), 'false')
})

test('确认时发现其他页面已保存新修订，退出预览并保留本地原稿', async (t) => {
  const { draft, browser, api, gateway } = await lab(t)
  await modelReplies(gateway, raiseThreshold)
  const saved = await draft()
  const page = await browser(saved.id)
  await send(page, instruction)
  await button(page, '退出预览').waitFor()
  const path = 'workflows/' + saved.id
  await api(
    path + '/draft',
    {
      title: saved.title,
      brief: '另一处改动',
      baseRevision: 1,
      document: saved.document,
    },
    'operator',
    'PUT',
  )
  await button(page, '确认应用').click()
  await page.getByText(/请重新核对后生成新提案/).waitFor()
  assert.equal(await button(page, '退出预览').count(), 0)
  assert.ok(await button(page, '撤销').isDisabled())
  assert.match(await page.locator('.conditionText').innerText(), /≥ 100 元/)
  assert.equal((await api(path)).brief, '另一处改动')
})

test('两次查询的同名变量按来源区分，切换提案可核对实际引用', async (t) => {
  const { draft, browser, gateway } = await lab(t)
  const saved = await draft(c.template('recall'))
  await modelReplies(gateway, {
    kind: 'configure',
    updates: [
      {
        nodeId: 'returned',
        field: 'when.rules.0.field',
        value: 'user.inactiveDays',
        reason: '引用第一次查询',
      },
    ],
  })
  const page = await browser(saved.id)
  const node = page.locator('.react-flow__node[data-id="returned"]')
  await send(page, '把 returned 的判断字段改为 user.inactiveDays，使用第一次查询的未登录天数')
  await button(page, '当前流程').click()
  assert.match(await node.innerText(), /第 2 次查询.*未登录天数 ≤ 7/s)
  await button(page, '应用后效果').click()
  assert.match(await node.innerText(), /第 1 次查询.*未登录天数 ≤ 7/s)
})
