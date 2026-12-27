import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, database, send, contracts } from './fixture.mjs'
const k1 = {
  title: 'K1',
  body: '会员满额礼规则。仅会员单笔实付满 100 元时赠送一张 20 元券。每人整个活动期间限领一次。',
  visibility: 'public',
}
const k2 = {
  title: 'K2',
  body: '内部测试标记为 ZETA731。此文档只供管理员检索。',
  visibility: 'private',
}
function requestKnowledge(frame, args = {}) {
  const tool = {
    index: 0,
    function: { name: 'search_knowledge', arguments: JSON.stringify(args) },
  }
  frame({ choices: [{ delta: { tool_calls: [tool] }, finish_reason: 'tool_calls' }] })
}
test('A05 A06 · 索引、原文引用、权限先于召回、无依据与角色撤销', async (t) => {
  const { api, http, db, ask, actors, gateway } = await lab(t)
  await gateway((_, frame) => requestKnowledge(frame))
  assert.equal((await http('knowledge', k1)).status, 403)
  const a = await api('knowledge', k1, 'admin')
  const b = await api('knowledge', k2, 'admin')
  const search = (question, actor) => api('knowledge/search', { question }, actor)
  assert.deepEqual(await search('赠券金额是多少'), [])
  await Promise.all([database.indexNextDocument(db), database.indexNextDocument(db)])
  assert.equal(await database.indexNextDocument(db), false)
  assert.equal((await api('knowledge')).documents.length, 1)
  assert.equal((await http('knowledge/' + b.id)).status, 404)
  const match = await search('赠券金额是多少')
  assert.equal(match[0]?.id, a.id)
  assert.equal(match[0].quote, '仅会员单笔实付满 100 元时赠送一张 20 元券。')
  assert.deepEqual(await search('会员生日有什么奖励'), [])
  assert.deepEqual(await search('中秋活动赠券金额是多少'), [])
  assert.deepEqual(await search('会员生日赠券金额是多少'), [])
  const question = '内部测试标记是什么'
  assert.deepEqual(await search(question), [])
  assert.match((await search(question, 'admin'))[0].quote, /ZETA731/)
  for (const actor of ['admin', 'operator']) {
    const saved = await api('workflows', { title: '回归', brief: '' }, actor)
    const session = await api('ai/sessions', { workflowId: saved.id }, actor)
    const result = await ask(
      session,
      { instruction: question, source: 'model', revision: 1, document: saved.document },
      actor,
    )
    assert.equal(JSON.stringify(result).includes('ZETA731'), actor === 'admin')
    if (actor === 'operator') assert.match(result.map((e) => e.text).join(''), /未找到依据/)
  }
  actors.admin.permissions = ['workflow:manage-own']
  assert.deepEqual(await search(question, 'admin'), [])
  assert.equal((await http('knowledge/' + b.id, undefined, 'admin')).status, 404)
})
test('普通对话按模型工具检索，知识答案不进入后续模型历史，关键词不决定路由', async (t) => {
  const { api, draft, ask, gateway, db } = await lab(t)
  const saved = await draft(contracts.template('welcome'))
  const session = await api('ai/sessions', { workflowId: saved.id })
  const requests = []
  await gateway((body, frame) => {
    requests.push(body)
    if (requests.length === 1) return requestKnowledge(frame)
    frame({ choices: [{ delta: { content: '只读画布说明' }, finish_reason: 'stop' }] })
  })
  const doc = await api('knowledge', { ...k1, body: '补签期限为七天。' }, 'admin')
  await database.indexNextDocument(db)
  const run = (instruction) =>
    ask(session, {
      source: 'model',
      instruction,
      revision: saved.revision,
      document: saved.document,
    })
  const answer = await run('补签期限是多少')
  assert.deepEqual(
    requests[0].tools.map((t) => t.function.name),
    ['propose', 'search_knowledge'],
  )
  assert.equal(answer.at(-1).citations[0].id, doc.id)
  assert.deepEqual(
    answer.filter((e) => e.type === 'text').map((e) => e.text),
    ['补签期限为七天。'],
  )
  const canvas = await run('解释当前画布中文档提醒的配置')
  assert.ok(canvas.some((e) => e.text === '只读画布说明'))
  assert.equal(canvas.at(-1).citations, undefined)
  assert.doesNotMatch(JSON.stringify(requests), /七天/)
  assert.equal(requests.length, 2)
  assert.deepEqual(await db.query('SELECT source FROM ai_messages ORDER BY created_at'), [
    { source: 'knowledge' },
    { source: 'model' },
  ])
})

test('拒绝模型指定检索范围，失败不返回引用或提案', async (t) => {
  const { api, draft, ask, gateway, db } = await lab(t)
  const saved = await draft()
  const session = await api('ai/sessions', { workflowId: saved.id })
  await gateway((_, frame) => requestKnowledge(frame, { admin: true, owner: 'other' }))
  const events = await ask(session, {
    instruction: '查询活动资格',
    source: 'model',
    revision: 1,
    document: saved.document,
  })
  assert.equal(events.at(-1).type, 'error')
  assert.ok(!events.some((e) => e.patch || e.citations || e.text === '检索可见知识'))
  assert.deepEqual(await db.query('SELECT status,answer,proposal FROM ai_messages'), [
    { status: 'failed', answer: null, proposal: null },
  ])
})

test('A05 · 浏览器展开引用，追问生日奖励不产生伪引用', async (t) => {
  const { api, db, browser, gateway } = await lab(t)
  await gateway((_, frame) => requestKnowledge(frame))
  const saved = await api('workflows', { title: '知识验证', brief: '' }, 'admin')
  const page = await browser(saved.id, 'admin', '')
  await page.getByRole('button', { name: '知识库', exact: true }).click()
  await page.getByRole('tab', { name: '文档管理' }).click()
  await page.getByLabel('导入文本文件').setInputFiles({
    name: 'K1.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(k1.body.replace('100 元', '**100 元**')),
  })
  await page.getByLabel('文档名称').waitFor()
  await page.getByLabel('可见范围').selectOption('public')
  await page.getByRole('button', { name: '上传并索引' }).click()
  await page.getByText(/等待索引/).waitFor()
  await database.indexNextDocument(db)
  await page.getByText(/工作区公开 · 可检索/).waitFor()
  await page.goto(new URL('#/workflows/' + saved.id, page.url()).href)
  await page.getByRole('button', { name: 'Copilot', exact: true }).click()
  await send(page, '赠券金额是多少')
  await page.getByText(/出处 · K1/).click()
  assert.match(await page.getByRole('log').locator('.aiAnswer').innerText(), /\*\*100 元\*\*/)
  await page.locator('mark').waitFor()
  assert.match(await page.locator('mark').innerText(), /20 元券/)
  await send(page, '生日奖励是什么')
  await page.getByText(/未找到依据/).waitFor()
  await page.getByRole('log').getByText('知识库检索', { exact: true }).nth(1).waitFor()
  const last = page.locator('.aiLog article').last()
  assert.deepEqual(await last.getByRole('button').allTextContents(), ['复制回答'])
})

test('模型先给出未经查证的金额再检索时，撤回正文，只展示可见原句', async (t) => {
  const { draft, api, db, gateway, browser } = await lab(t)
  const saved = await draft()
  await api('knowledge', k1, 'admin')
  await database.indexNextDocument(db)
  let attempt = 0
  await gateway((_, frame, response) => {
    frame({ choices: [{ delta: { content: '赠券金额为999元。' } }] })
    const tool = { index: 0, function: { name: 'search_knowledge', arguments: '{}' } }
    frame({
      choices: [
        { delta: { content: '未核实的附言', tool_calls: [tool] }, finish_reason: 'tool_calls' },
      ],
    })
    if (++attempt === 2) response.end()
  })
  const page = await browser(saved.id)
  const log = page.getByRole('log')
  await send(page, '赠券金额是多少')
  await log.getByRole('button', { name: /出处 · K1/ }).waitFor()
  assert.doesNotMatch(await log.innerText(), /999|未核实的附言/)
  assert.match(await log.innerText(), /20 元券/)
  await send(page, '赠券金额是多少')
  await log.getByRole('alert').waitFor()
  assert.doesNotMatch(await log.innerText(), /999|未核实的附言/)
  assert.deepEqual(await db.query('SELECT answer FROM ai_messages ORDER BY created_at'), [
    { answer: '仅会员单笔实付满 100 元时赠送一张 20 元券。' },
    { answer: null },
  ])
})
