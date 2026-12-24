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
test('A05 A06 · 索引、原文引用、权限先于召回、无依据与角色撤销', async (t) => {
  const { api, http, db, ask, actors } = await lab(t)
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
      { instruction: question, source: 'knowledge', revision: 1, document: saved.document },
      actor,
    )
    assert.equal(JSON.stringify(result).includes('ZETA731'), actor === 'admin')
    if (actor === 'operator') assert.match(result.map((e) => e.text).join(''), /未找到依据/)
  }
  actors.admin.permissions = ['workflow:manage-own']
  assert.deepEqual(await search(question, 'admin'), [])
  assert.equal((await http('knowledge/' + b.id, undefined, 'admin')).status, 404)
})
test('模型模式的知识问答仍要原文依据，咨询画布、创建及改券走模型', async (t) => {
  const { api, draft, ask, gateway } = await lab(t)
  const saved = await draft(contracts.template('welcome'))
  const session = await api('ai/sessions', { workflowId: saved.id })
  let calls = 0
  await gateway((body, frame) => {
    calls++
    frame({ choices: [{ delta: { content: '生日奖励为999元。' }, finish_reason: 'stop' }] })
  })
  const run = async (instruction) =>
    (
      await ask(session, {
        source: 'model',
        instruction,
        revision: saved.revision,
        document: saved.document,
      })
    )
      .map((e) => e.text)
      .join('')
  for (const question of [
    '知识库文档里的生日奖励是什么',
    '内部测试标记是什么',
    '会员生日有什么奖励',
    '赠券金额是多少',
  ]) {
    const answer = await run(question)
    assert.match(answer, /未找到依据/)
    assert.doesNotMatch(answer, /999/)
  }
  assert.equal(calls, 0)
  for (const instruction of ['生成生日活动', '修改赠券金额到30元', '当前画布券面额是多少']) {
    assert.match(await run(instruction), /等待模型/)
  }
  assert.equal(calls, 3)
})
test('A05 · 浏览器展开引用，追问生日奖励不产生伪引用', async (t) => {
  const { api, db, browser } = await lab(t)
  const saved = await api('workflows', { title: '知识验证', brief: '' }, 'admin')
  const page = await browser(saved.id, 'admin')
  await page.getByRole('button', { name: '知识库', exact: true }).click()
  await page
    .getByLabel('导入文本文件')
    .setInputFiles({ name: 'K1.txt', mimeType: 'text/plain', buffer: Buffer.from(k1.body) })
  await page.locator('input[maxlength="120"]').waitFor()
  await page.getByLabel('可见范围').selectOption('public')
  await page.getByRole('button', { name: '上传并索引' }).click()
  await page.getByText(/等待索引/).waitFor()
  await database.indexNextDocument(db)
  await page.getByText(/工作区公开 · 可检索/).waitFor()
  await page.getByText('根据文档提问').click()
  await send(page, '赠券金额是多少')
  await page.getByText(/出处 · K1/).click()
  await page.locator('mark').waitFor()
  assert.match(await page.locator('mark').innerText(), /20 元券/)
  await send(page, '生日奖励是什么')
  await page.getByText(/未找到依据/).waitFor()
  assert.equal(await page.locator('.aiLog article').last().getByRole('button').count(), 0)
})
