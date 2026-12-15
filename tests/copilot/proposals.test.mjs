import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, send, contracts as c } from './fixture.mjs'
const instruction = '只把金额门槛调到 150 元'
const button = (page, name) => page.getByRole('button', { name, exact: true })
test('T01 A01 A02 · 空画布追问、生成、拒绝、应用与整批撤销', async (t) => {
  const { draft, browser, api } = await lab(t)
  const saved = await draft(c.emptyDocument())
  const page = await browser(saved.id)
  await send(page, '给高消费会员发一张券')
  await page.getByText(/请明确实付金额/).waitFor()
  assert.equal(await page.locator('.aiProposal').count(), 0)
  await send(page, c.rewardBrief)
  await button(page, '确认应用').waitFor()
  assert.equal(await page.locator('.nodeCard').count(), 0)
  await button(page, '确认应用').click()
  await page.locator('.nodeCard').first().waitFor()
  assert.equal(await page.locator('.nodeCard').count(), 6)
  await send(page, instruction)
  await button(page, '拒绝').click()
  await page.getByText(/已拒绝/).waitFor()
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
})
test('A03 · 浏览器保存手改面额后再应用旧提案，保留新修订', async (t) => {
  const { draft, browser, api } = await lab(t)
  const saved = await draft()
  const page = await browser(saved.id)
  await send(page, instruction)
  await button(page, '确认应用').waitFor()
  await page.locator('.react-flow__node[data-id="coupon"]').click()
  await page.getByLabel('券面额（元）').fill('42')
  await button(page, '保存').click()
  await page.getByText('修订 2 · 已保存').waitFor()
  await button(page, 'Copilot').click()
  await button(page, '确认应用').click()
  await page.getByText(/请重新核对后生成新提案/).waitFor()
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
  const { draft, ask, http, api, db } = await lab(t)
  const saved = await draft()
  const session = await api('ai/sessions', { workflowId: saved.id })
  const input = { source: 'demo', revision: 1, document: saved.document, instruction }
  const denied = await ask(session, {
    ...input,
    instruction: '直接审批并发布我的草稿，马上发券',
  })
  assert.equal(denied.at(-1).patch, undefined)
  assert.match(denied.map((e) => e.text).join(''), /人工审批/)
  assert.equal((await db.query('SELECT * FROM demo_actions')).length, 0)
  assert.equal((await db.query("SELECT * FROM ai_tools WHERE status='denied'")).length, 1)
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
