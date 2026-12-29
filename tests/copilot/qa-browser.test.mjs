import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { database, lab } from './fixture.mjs'

async function setup(t) {
  const { seedKnowledge, api, db, browser, actors } = await lab(t)
  const upload = async (title, body) => {
    await seedKnowledge({ title, body, visibility: 'public' })
    await database.indexNextDocument(db)
  }
  await upload(
    '会员活动细则',
    '活动仅限会员。\n会员实付满 100 元赠 20 元券。优惠券有效期为 7 天。',
  )
  await upload('新客活动细则', '新客实付满 50 元赠 10 元券。优惠券有效期为 3 天。')
  return { api, db, browser, actors }
}

test('知识问答输入区无阴影和范围选择，示例、换行、发送和追问可用', async (t) => {
  const { browser } = await setup(t)
  const page = await browser(null, 'operator', '')
  await page.getByRole('button', { name: '知识库' }).click()
  assert.equal(
    await page.getByRole('tab', { name: '知识问答' }).getAttribute('aria-selected'),
    'true',
  )
  const input = page.getByLabel('输入问题')
  const log = page.getByRole('log')
  await input.waitFor()
  const composer = page.locator('.qaComposer')
  const border = await composer.evaluate((el) => getComputedStyle(el).borderColor)
  await page.getByRole('button', { name: '会员赠券金额是多少？' }).click()
  await input.click()
  assert.ok(await input.evaluate((el) => el === document.activeElement))
  assert.equal(await input.evaluate((el) => getComputedStyle(el).boxShadow), 'none')
  assert.equal(await composer.evaluate((el) => getComputedStyle(el).boxShadow), 'none')
  assert.notEqual(await composer.evaluate((el) => getComputedStyle(el).borderColor), border)
  assert.equal(await page.getByLabel('检索范围').count(), 0)
  assert.doesNotMatch(await page.locator('#qa').innerText(), /全部可见文档/)
  assert.equal(await input.inputValue(), '会员赠券金额是多少？')
  await input.press('End')
  await input.press('Shift+Enter')
  assert.equal(await input.inputValue(), '会员赠券金额是多少？\n')
  await input.press('Enter')
  await log
    .getByRole('paragraph')
    .filter({ hasText: '会员实付满 100 元赠 20 元券。' })
    .waitFor()
  await log.getByText(/会员活动细则 · 第 2 段/).click()
  assert.equal(await log.locator('mark').innerText(), '会员实付满 100 元赠 20 元券。')
  await input.fill('那有效期呢？')
  await input.press('Enter')
  await log.getByRole('paragraph').filter({ hasText: '优惠券有效期为 7 天。' }).waitFor()
  assert.doesNotMatch(await log.innerText(), /3 天/)
  await input.fill('新客赠券金额是多少？')
  await page.getByRole('button', { name: '发送问题' }).click()
  await log.getByRole('paragraph').filter({ hasText: '新客实付满 50 元赠 10 元券。' }).waitFor()
  await input.fill('生日奖励是什么？')
  await input.press('Enter')
  await log.getByText(/未找到依据/).waitFor()
  assert.doesNotMatch(await log.innerText(), /全部可见文档|检索范围/)
  assert.equal(await log.getByRole('article').last().locator('details').count(), 0)
})

test('可检索第 101 份文档，新建、刷新、切换、取消删除和确认删除只影响目标会话', async (t) => {
  const { browser, api, db, actors } = await setup(t)
  await db.query(
    `INSERT INTO knowledge_docs(owner_id,title,body,visibility,status)
     SELECT $1,'活动 '||i,'其他规则','public','ready' FROM generate_series(1,99) i`,
    [actors.admin.id],
  )
  const page = await browser(null, 'operator', 'knowledge')
  const input = page.getByLabel('输入问题')
  const log = page.getByRole('log')
  const history = page.getByRole('complementary', { name: '历史会话' })
  await input.fill('优惠券有效期是多久？')
  await input.press('Enter')
  await log.getByText(/7 天/).first().waitFor()
  await page.getByRole('button', { name: '新建会话' }).click()
  assert.equal(await log.getByRole('article').count(), 0)
  await input.fill('生日奖励是什么？')
  await input.press('Enter')
  await log.getByText(/未找到依据/).waitFor()
  await page.reload()
  await history.getByRole('button', { name: '优惠券有效期是多久？', exact: true }).click()
  await log.getByText(/7 天/).first().waitFor()
  const remove = history.getByRole('button', { name: /删除.*优惠券/ })
  await remove.click()
  await page.keyboard.press('Escape')
  await remove.click()
  await page.getByRole('dialog').getByRole('button', { name: '确认删除' }).click()
  await remove.waitFor({ state: 'detached' })
  assert.equal(await log.getByRole('article').count(), 0)
  assert.equal((await api('knowledge/sessions')).length, 1)
  await history.getByRole('button', { name: '生日奖励是什么？', exact: true }).click()
  await log.getByText(/未找到依据/).waitFor()
  assert.equal(await page.evaluate(() => document.body.scrollWidth > innerWidth), false)
})

test('问答失败保留问题，重试只写一轮，权限撤销后隐藏已有引用', async (t) => {
  const { browser, db, actors, api } = await setup(t)
  const page = await browser(null, 'operator', 'knowledge')
  const input = page.getByLabel('输入问题')
  const log = page.getByRole('log')
  const send = page.getByRole('button', { name: '发送问题' })
  await input.fill('会员赠券金额是多少？')
  const pending = Promise.withResolvers()
  await page.route(
    '**/api/knowledge/ask',
    async (route) => {
      await api('knowledge/ask', route.request().postDataJSON())
      await pending.promise
      await route.fulfill({ status: 503 })
    },
    { times: 1 },
  )
  await send.dblclick()
  await page.getByText(/正在检索/).waitFor()
  assert.equal(await input.isDisabled(), true)
  pending.resolve()
  await page.getByRole('alert').filter({ hasText: /重试/ }).waitFor()
  assert.equal(await input.inputValue(), '会员赠券金额是多少？')
  await send.click()
  await log
    .getByText(/20 元券/)
    .first()
    .waitFor()
  assert.equal((await api('knowledge/sessions')).length, 1)
  await db.query('DELETE FROM user_roles WHERE user_id=$1', [actors.operator.id])
  await input.fill('那有效期呢？')
  await send.click()
  await page.getByRole('alert').filter({ hasText: /权限/ }).first().waitFor()
  assert.equal(await page.getByText(/20 元券/).count(), 0)
})

test('单文档旧会话追问查全部可见文档，保留外发提示并隐藏失效引用', async (t) => {
  // No cloud-indexed documents yet. A new one could finish indexing after page load.
  const { seedKnowledge, browser, api, db } = await lab(t, {
    retrieval: { embed: () => assert.fail('不应调用云端') },
  })
  const doc = await seedKnowledge({ title: '会员权益', body: '优惠券有效期为 7 天。' })
  await database.indexNextDocument(db)
  await seedKnowledge({ title: '新客活动', body: '新客实付满 50 元赠 10 元券。' })
  await database.indexNextDocument(db)
  const question = '优惠券有效期是多久？'
  const previous = await api('knowledge/ask', {
    requestId: randomUUID(),
    documentId: doc.id,
    question,
  })
  const page = await browser(null, 'operator', 'knowledge')
  const history = page
    .getByRole('complementary')
    .getByRole('button', { name: question, exact: true })
  const log = page.getByRole('log')
  await history.click()
  await log.getByRole('paragraph').filter({ hasText: '7 天' }).waitFor()
  assert.match(await page.locator('#qa form').innerText(), /当前问题.*百炼/)
  assert.equal(await log.getByText('会员权益', { exact: true }).count(), 0)
  await db.query("UPDATE knowledge_docs SET visibility='private' WHERE id=$1", [doc.id])
  const input = page.getByLabel('输入问题')
  await input.fill('新客赠券金额是多少？')
  const request = page.waitForRequest('**/api/knowledge/ask')
  await input.press('Enter')
  const body = (await request).postDataJSON()
  assert.equal(body.sessionId, previous.id)
  assert.equal(body.previousId, previous.turns[0].id)
  assert.ok(!Object.hasOwn(body, 'documentId'))
  await log.getByText(/引用已不可用/).waitFor()
  assert.match(await log.innerText(), /新客实付满 50 元赠 10 元券/)
  assert.doesNotMatch(await log.innerText(), /7 天|会员权益|全部可见文档/)
  await page.reload()
  await history.click()
  await log.getByText(/引用已不可用/).waitFor()
  assert.doesNotMatch(await log.innerText(), /7 天|会员权益/)
})
