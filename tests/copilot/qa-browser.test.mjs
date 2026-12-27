import test from 'node:test'
import assert from 'node:assert/strict'
import { database, lab } from './fixture.mjs'

async function setup(t) {
  const { seedKnowledge, api, db, browser, actors } = await lab(t)
  const upload = async (title, body) => {
    const doc = await seedKnowledge({ title, body, visibility: 'public' })
    await database.indexNextDocument(db)
    return doc.id
  }
  const member = await upload(
    '会员活动细则',
    '活动仅限会员。\n会员实付满 100 元赠 20 元券。优惠券有效期为 7 天。',
  )
  const newcomer = await upload(
    '新客活动细则',
    '新客实付满 50 元赠 10 元券。优惠券有效期为 3 天。',
  )
  return { api, db, browser, actors, member, newcomer }
}

test('知识库默认问答，示例、引用、连续追问和切换范围均可独立使用', async (t) => {
  const { browser, newcomer } = await setup(t)
  const page = await browser(null, 'operator', '')
  await page.getByRole('button', { name: '知识库' }).click()
  assert.equal(
    await page.getByRole('tab', { name: '知识问答' }).getAttribute('aria-selected'),
    'true',
  )
  const scope = page.getByLabel('检索范围')
  const input = page.getByLabel('输入问题')
  const log = page.getByRole('log')
  assert.equal(await scope.inputValue(), '')
  await page.getByRole('button', { name: '会员赠券金额是多少？' }).click()
  assert.equal(await input.inputValue(), '会员赠券金额是多少？')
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
  await scope.selectOption(newcomer)
  await input.fill('优惠券有效期是多久？')
  await page.getByRole('button', { name: '发送问题' }).click()
  await log.getByRole('paragraph').filter({ hasText: '优惠券有效期为 3 天。' }).waitFor()
  await input.fill('生日奖励是什么？')
  await input.press('Enter')
  await log.getByText(/未找到依据/).waitFor()
  assert.equal(await log.getByRole('article').last().locator('details').count(), 0)
})

test('可选第 101 份文档，新建、刷新、切换、取消删除和确认删除只影响目标会话', async (t) => {
  const { browser, api, db, actors, member } = await setup(t)
  await db.query(
    `INSERT INTO knowledge_docs(owner_id,title,body,visibility,status)
     SELECT $1,'活动 '||i,'其他规则','public','ready' FROM generate_series(1,99) i`,
    [actors.admin.id],
  )
  const page = await browser(null, 'operator', 'knowledge')
  const scope = page.getByLabel('检索范围')
  const input = page.getByLabel('输入问题')
  const log = page.getByRole('log')
  const history = page.getByRole('complementary', { name: '历史会话' })
  await scope.selectOption(member)
  await input.fill('优惠券有效期是多久？')
  await input.press('Enter')
  await log.getByText(/7 天/).first().waitFor()
  await page.getByRole('button', { name: '新建会话' }).click()
  assert.equal(await scope.inputValue(), '')
  assert.equal(await log.getByRole('article').count(), 0)
  await input.fill('生日奖励是什么？')
  await input.press('Enter')
  await log.getByText(/未找到依据/).waitFor()
  await page.reload()
  await history.getByRole('button', { name: '优惠券有效期是多久？', exact: true }).click()
  await log.getByText(/7 天/).first().waitFor()
  assert.equal(await scope.inputValue(), member)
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

test('百炼开启时按范围提示外发，所选文档失效后不扩大范围或泄露历史原句', async (t) => {
  // No cloud-indexed documents yet. A new one could finish indexing after page load.
  const { seedKnowledge, browser, api, db } = await lab(t, {
    retrieval: { embed: () => assert.fail('不应调用云端') },
  })
  const doc = await seedKnowledge({
    title: '会员权益',
    body: '优惠券有效期为 7 天。',
    visibility: 'public',
  })
  await database.indexNextDocument(db)
  const page = await browser(null, 'operator', 'knowledge')
  const scope = page.getByLabel('检索范围')
  const input = page.getByLabel('输入问题')
  const send = page.getByRole('button', { name: '发送问题' })
  const log = page.getByRole('log')
  await page.getByText(/当前问题.*百炼/).waitFor()
  await scope.selectOption(doc.id)
  await page.getByText(/仅在本机检索/).waitFor()
  await input.fill('优惠券有效期是多久？')
  await send.click()
  await log.getByRole('paragraph').filter({ hasText: '7 天' }).waitFor()
  await db.query("UPDATE knowledge_docs SET visibility='private' WHERE id=$1", [doc.id])
  await input.fill('那有效期呢？')
  await send.click()
  await page
    .getByRole('alert')
    .filter({ hasText: /重新选择/ })
    .waitFor()
  await log.getByText('原文档不可用').waitFor()
  assert.equal(await scope.inputValue(), doc.id)
  assert.equal(await send.isDisabled(), true)
  assert.equal(await input.inputValue(), '那有效期呢？')
  assert.doesNotMatch(await log.innerText(), /7 天|会员权益/)
  await page.reload()
  await page
    .getByRole('complementary')
    .getByRole('button', { name: '优惠券有效期是多久？', exact: true })
    .click()
  await log.getByText('原文档不可用').waitFor()
  assert.equal(await scope.inputValue(), doc.id)
  assert.doesNotMatch(await log.innerText(), /7 天|会员权益/)
})
