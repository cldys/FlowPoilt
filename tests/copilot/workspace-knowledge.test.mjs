import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { database, lab } from './fixture.mjs'

const md = (name, text) => ({ name, mimeType: 'text/markdown', buffer: Buffer.from(text) })
const member = md('会员规则.md', '会员每月可领取一张优惠券。')
const points = md('消费积分.md', '消费一元积一分。')
const retrieval = {
  embed: async (parts) => parts.map(() => JSON.stringify(Array(512).fill(1))),
}

async function archive(files) {
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url))
  const { ZipWriter, Uint8ArrayWriter, Uint8ArrayReader } = require('@zip.js/zip.js')
  const zip = new ZipWriter(new Uint8ArrayWriter())
  for (const file of files) await zip.add(file.name, new Uint8ArrayReader(file.buffer))
  return {
    name: '规则.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(await zip.close()),
  }
}

test('管理员预览多份 Markdown，取消不入队，确认后刷新仍可看到进度', async (t) => {
  const { browser, db, api } = await lab(t, { retrieval })
  const page = await browser(null, 'admin', '')
  const tab = page.getByRole('navigation').getByRole('button', { name: '知识库' })
  await tab.click()
  await page.getByRole('tab', { name: '文档管理' }).click()
  await page.getByText('暂无可见文档').waitFor()
  assert.equal(new URL(page.url()).hash, '#/knowledge')
  assert.equal(await tab.getAttribute('aria-pressed'), 'true')
  assert.equal(await page.getByLabel(/文档名称|原文|可见范围|索引方式/).count(), 0)
  const picker = page.getByLabel('选择文档')
  await picker.setInputFiles([member, points])
  await page.getByText('新增 2').waitFor()
  await page.getByRole('button', { name: '取消' }).click()
  assert.equal((await api('knowledge')).documents.length, 0)
  await picker.setInputFiles([member, points, md('空白.md', '  ')])
  await page.getByText('未导入 1').click()
  await page.getByText(/空白\.md.*空/).waitFor()
  await page.getByRole('button', { name: '确认导入' }).dblclick()
  await page.getByText(/已提交/).waitFor()
  const docs = (await api('knowledge')).documents
  assert.equal(docs.length, 2)
  assert.ok(docs.every((doc) => doc.cloud && doc.visibility === 'public'))
  await page.reload()
  await page.getByRole('tab', { name: '文档管理' }).click()
  const rows = page.getByRole('article')
  await rows.filter({ hasText: member.name }).getByText('排队中').waitFor()
  await page.getByText('排队 2').waitFor()
  const embedding = Promise.withResolvers()
  const job = database.indexNextDocument(db, {
    embed: async (parts) => {
      await embedding.promise
      return retrieval.embed(parts)
    },
  })
  try {
    await rows.getByText('Embedding 中').waitFor()
  } finally {
    embedding.resolve()
    await job
  }
  await database.indexNextDocument(db, retrieval)
  await page.getByText('可检索 2').waitFor()
  assert.equal(await rows.getByText('可检索').count(), 2)
  await picker.setInputFiles([member, md(points.name, '消费一元积两分。')])
  await page.getByText('替换 1').waitFor()
  await page.getByText('跳过 1').waitFor()
  await page.getByRole('button', { name: '确认导入' }).click()
  await rows.getByText('排队中').waitFor()
  assert.equal(await rows.getByText('可检索').count(), 2)
  await rows.filter({ hasText: '排队中' }).getByRole('button', { name: /删除/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText(/保留原版/).waitFor()
  await dialog.getByRole('button', { name: '取消' }).click()
  assert.equal(await rows.count(), 3)
  await rows.filter({ hasText: '排队中' }).getByRole('button', { name: /删除/ }).click()
  await dialog.getByRole('button', { name: '确认删除' }).click()
  await rows.getByText('排队中').waitFor({ state: 'detached' })
  assert.equal((await api('knowledge')).documents.length, 2)
})

test('确认框打开期间新版已生效，旧的删除确认不能删除生效版本', async (t) => {
  const { browser, db, api, seedKnowledge } = await lab(t, { retrieval })
  const old = await seedKnowledge({ title: member.name, body: '旧版会员规则' })
  await database.indexNextDocument(db)
  const page = await browser(null, 'admin', 'knowledge')
  await page.getByRole('tab', { name: '文档管理' }).click()
  await page.getByLabel('选择文档').setInputFiles(member)
  await page.getByRole('button', { name: '确认导入' }).click()
  await page.getByRole('button', { name: /删除.*新版/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText(/保留原版/).waitFor()
  await database.indexNextDocument(db, retrieval)
  await page.locator('.documentState[data-status="pending"]').waitFor({ state: 'detached' })
  await dialog.getByRole('button', { name: '确认删除' }).click()
  await page
    .getByRole('alert')
    .filter({ hasText: /版本已变化/ })
    .waitFor()
  const { documents } = await api('knowledge')
  assert.equal(documents.length, 1)
  assert.notEqual(documents[0].id, old.id)
  assert.equal(documents[0].status, 'ready')
})

test('同名文档只有失败任务时，预览说明确认后移除旧任务', async (t) => {
  const { browser, db, api, seedKnowledge } = await lab(t, { retrieval })
  const failed = await seedKnowledge({ title: member.name, body: '旧规则', cloud: true })
  await db.query("UPDATE knowledge_docs SET status='failed' WHERE id=$1", [failed.id])
  const page = await browser(null, 'admin', 'knowledge')
  await page.getByRole('tab', { name: '文档管理' }).click()
  await page.getByLabel('选择文档').setInputFiles(member)
  await page.getByText('替换 1').waitFor()
  await page.getByText(/确认后.*移除.*失败任务/).waitFor({ timeout: 2000 })
  assert.equal((await api('knowledge')).documents[0].id, failed.id)
  await page.getByRole('button', { name: '确认导入' }).click()
  await page.getByRole('article').getByText('排队中').waitFor()
  const { documents } = await api('knowledge')
  assert.equal(documents.length, 1)
  assert.notEqual(documents[0].id, failed.id)
  assert.equal(documents[0].replacesId, null)
})

test('未启用百炼时禁用导入并解释原因', async (t) => {
  const { browser } = await lab(t)
  const page = await browser(null, 'admin', 'knowledge')
  await page.getByRole('tab', { name: '文档管理' }).click()
  await page.getByText(/未启用百炼/).waitFor()
  assert.ok(await page.getByLabel('选择文档').isDisabled())
})

test('ZIP 预览和文档列表只显示文件名，不同目录的同名文档各占一行', async (t) => {
  const { browser } = await lab(t, { retrieval })
  const title = '12-画布连线与快捷键.md'
  const file = await archive([
    md('导入文档/02-编排/' + title, '快捷键说明'),
    md('其他目录/' + title, '快捷键说明'),
    md('其他目录/空白.md', '  '),
  ])
  const page = await browser(null, 'admin', 'knowledge')
  await page.getByRole('tab', { name: '文档管理' }).click()
  const picker = page.getByLabel('选择文档')
  await picker.setInputFiles(file)
  const upload = page.getByRole('complementary', { name: '导入文档' })
  await upload.getByText('新增 2').click()
  const items = upload.getByRole('listitem')
  assert.match(await items.first().textContent(), /^未导入空白\.md.*空/)
  assert.deepEqual((await items.allTextContents()).slice(1), ['新增' + title, '新增' + title])
  await upload.getByText(/有 2 篇.*正文相同/).click()
  assert.deepEqual((await items.allTextContents()).slice(3), [title, title])
  await upload.getByRole('button', { name: '确认导入' }).click()
  await page.getByText('排队 2').waitFor()
  const rows = page.getByRole('article')
  assert.equal(await rows.getByText(title, { exact: true }).count(), 2)
  await picker.setInputFiles(file)
  await upload.getByText('跳过 2').click()
  assert.deepEqual((await items.allTextContents()).slice(1), ['跳过' + title, '跳过' + title])
})

test('从百篇文档末尾预览 ZIP，确认后回到新批次，长文件名不会挤出操作按钮', async (t) => {
  const { browser, db, actors } = await lab(t, { retrieval })
  await db.query(
    `INSERT INTO knowledge_docs(owner_id,title,body,visibility,status)
     SELECT $1,'规则 '||i,'规则内容','public','ready' FROM generate_series(1,100) i`,
    [actors.admin.id],
  )
  const title = '会员积分政策'.repeat(26) + '说明.md'
  const file = await archive([
    { ...member, name: '资料/' + title },
    { ...points, name: '附件.txt' },
  ])
  const page = await browser(null, 'admin', 'knowledge')
  await page.setViewportSize({ width: 1080, height: 740 })
  await page.getByRole('tab', { name: '文档管理' }).click()
  const rows = page.getByRole('article')
  await rows.nth(99).scrollIntoViewIfNeeded()
  const picker = page.getByLabel('选择文档')
  await picker.setInputFiles(Array.from({ length: 201 }, (_, n) => md(n + '.md', '规则')))
  await page
    .getByRole('alert')
    .filter({ hasText: /最多.*200/ })
    .waitFor()
  await picker.setInputFiles({
    name: '规则.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from('broken'),
  })
  await page.getByRole('alert').filter({ hasText: /ZIP/ }).waitFor()
  await picker.setInputFiles(file)
  await page.getByText('新增 1').click()
  await page.getByText(title).waitFor()
  await page.getByRole('button', { name: '确认导入' }).click()
  await page.getByText('排队 1').waitFor()
  await rows.first().getByText(title, { exact: true }).waitFor()
  assert.equal(await rows.count(), 101)
  const bounds = await rows.first().getByRole('button', { name: /删除/ }).boundingBox()
  assert.ok(bounds.y > 0 && bounds.y + bounds.height <= 740)
  assert.ok(bounds.x > 0 && bounds.x + bounds.width <= 1080)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})

test('旧 ZIP 文档的范围和引用只显示文件名，删除后隐藏出处且范围不会扩大', async (t) => {
  const { browser, db, seedKnowledge } = await lab(t)
  const doc = await seedKnowledge({
    title: '历史资料/会员权益.md',
    body: '优惠券有效期为 7 天。',
  })
  await database.indexNextDocument(db)
  const page = await browser(null, 'admin', 'knowledge')
  const scope = page.getByLabel('检索范围')
  await scope.selectOption(doc.id)
  assert.equal(await scope.locator('option:checked').textContent(), '会员权益.md')
  await page.getByLabel('输入问题').fill('优惠券有效期是多久？')
  await page.getByRole('button', { name: '发送问题' }).click()
  const log = page.getByRole('log')
  await log.getByRole('paragraph').filter({ hasText: '7 天' }).waitFor()
  assert.match(await log.innerText(), /会员权益\.md · 第 1 段/)
  assert.doesNotMatch(await log.innerText(), /历史资料/)
  await page.getByRole('tab', { name: '文档管理' }).click()
  await page.getByRole('button', { name: /删除.*会员权益/ }).click()
  await page.getByRole('button', { name: '确认删除' }).click()
  await page.getByText('暂无可见文档').waitFor()
  await page.getByRole('tab', { name: '知识问答' }).click()
  await log.getByText('原文档不可用').waitFor()
  assert.doesNotMatch(await log.innerText(), /7 天|会员权益/)
  assert.equal(await scope.inputValue(), doc.id)
  assert.ok(await page.getByRole('button', { name: '发送问题' }).isDisabled())
})

test('运营从导航只能查看公开文档，无编排权限者直达知识库也不能读取', async (t) => {
  const { browser, seedKnowledge, http, db } = await lab(t, { retrieval })
  await seedKnowledge({ title: '对外活动', body: '活动一', visibility: 'public' })
  await seedKnowledge({ title: '内部活动', body: '活动二', visibility: 'private' })
  await db.query("UPDATE knowledge_docs SET status='failed'")
  const page = await browser(null, 'operator', '')
  const nav = page.getByRole('navigation')
  await nav.getByRole('button', { name: '知识库' }).click()
  await page.getByRole('tab', { name: '文档管理' }).click()
  await page.getByText('对外活动').waitFor()
  assert.equal(await page.getByText('内部活动').count(), 0)
  assert.equal(await page.getByLabel('选择文档').count(), 0)
  assert.equal(await page.getByRole('button', { name: /导入|删除|重试/ }).count(), 0)

  let reads = 0
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === '/api/knowledge') reads++
  })
  await page.setExtraHTTPHeaders({ 'X-Lab-Actor': 'reviewb' })
  await page.reload()
  await page.getByRole('region', { name: '审批任务' }).waitFor()
  assert.equal(await nav.getByRole('button', { name: '知识库' }).count(), 0)
  assert.equal(await page.getByText('对外活动').count(), 0)
  assert.equal(reads, 0)
  assert.equal((await http('knowledge', undefined, 'reviewb')).status, 403)
})

test('知识库加载和导入失败均可重试，预览失效时需重新核对', async (t) => {
  const { browser, api, seedKnowledge, db } = await lab(t, { retrieval })
  const page = await browser(null, 'admin', '')
  const fail = (route) => route.fulfill({ status: 503 })
  const loading = Promise.withResolvers()
  await page.route('**/api/knowledge', (route) => loading.promise.then(() => fail(route)), {
    times: 1,
  })
  await page.getByRole('button', { name: '知识库' }).click()
  await page.getByRole('tab', { name: '文档管理' }).click()
  await page.getByText(/正在加载文档/).waitFor()
  assert.equal(await page.getByText('暂无可见文档').count(), 0)
  loading.resolve()
  await page
    .getByRole('alert')
    .filter({ hasText: /加载失败/ })
    .waitFor()
  assert.equal(await page.getByText('暂无可见文档').count(), 0)
  await page.getByRole('button', { name: /重试/ }).click()
  await page.getByText('暂无可见文档').waitFor()
  await page.getByLabel('选择文档').setInputFiles(points)
  await page.getByText('新增 1').waitFor()
  await page.route('**/api/knowledge/imports', fail, { times: 1 })
  const submit = page.getByRole('button', { name: '确认导入' })
  await submit.click()
  await page
    .getByRole('alert')
    .filter({ hasText: /导入失败/ })
    .waitFor()
  await seedKnowledge({ title: points.name, body: '先入库的版本' })
  await database.indexNextDocument(db)
  await submit.click()
  await page.getByRole('button', { name: '重新预览' }).click()
  await page.getByText('替换 1').waitFor()
  assert.equal((await api('knowledge')).documents.length, 1)
  await submit.click()
  await page.getByText(/已提交/).waitFor()
  assert.equal((await api('knowledge')).documents.length, 2)
})

test('文档刷新失败保留预览，权限撤销后隐藏旧文档和表单', async (t) => {
  const { browser, seedKnowledge, db, actors } = await lab(t, { retrieval })
  await seedKnowledge({ title: '私有规则', body: '会员奖励', visibility: 'private' })
  await database.indexNextDocument(db)
  const page = await browser(null, 'admin', 'knowledge')
  await page.getByRole('tab', { name: '文档管理' }).click()
  const doc = page.getByText('私有规则')
  await doc.waitFor()
  const picker = page.getByLabel('选择文档')
  await picker.setInputFiles(member)
  await page.getByText('新增 1').waitFor()
  const refresh = page.getByRole('button', { name: '刷新文档' })
  await page.route('**/api/knowledge', (route) => route.fulfill({ status: 503 }), { times: 1 })
  await refresh.click()
  await page
    .getByRole('alert')
    .filter({ hasText: /加载失败/ })
    .waitFor()
  await page.getByRole('button', { name: /重试/ }).click()
  await doc.waitFor()
  assert.ok(await page.getByText('新增 1').isVisible())

  await db.query('DELETE FROM user_roles WHERE user_id=$1', [actors.admin.id])
  await refresh.click()
  await page.getByRole('alert').filter({ hasText: /权限/ }).waitFor()
  assert.equal(await doc.count(), 0)
  assert.equal(await picker.count(), 0)
})

test('切换批次可筛选失败项，支持单篇及整批重试', async (t) => {
  const { browser, db, api } = await lab(t, { retrieval })
  const page = await browser(null, 'admin', 'knowledge')
  await page.getByRole('tab', { name: '文档管理' }).click()
  const picker = page.getByLabel('选择文档')
  const submit = page.getByRole('button', { name: '确认导入' })
  await picker.setInputFiles([member, points])
  await submit.click()
  await page.getByText('排队 2').waitFor()
  const fail = {
    embed: async () => {
      throw Error('synthetic')
    },
  }
  await database.indexNextDocument(db, fail)
  await database.indexNextDocument(db, fail)
  await page.getByText('失败 2').waitFor()
  const { documents } = await api('knowledge', undefined, 'admin')
  await picker.setInputFiles(md('新规则.md', '新的规则'))
  await submit.click()
  await page.getByText('排队 1').waitFor()
  await page.getByLabel('导入批次').selectOption(documents[0].batchId)
  await page.getByRole('button', { name: '查看失败项' }).click()
  const rows = page.getByRole('article')
  assert.equal(await rows.count(), 2)
  assert.ok(documents[0].error)
  assert.ok((await rows.first().innerText()).includes(documents[0].error))
  await rows.getByRole('button', { name: /重试/ }).first().click()
  await page.getByText('失败 1').waitFor()
  assert.equal(await rows.count(), 1)
  await page.getByRole('button', { name: '重试本批失败项' }).click()
  await page.getByText('排队 2').waitFor()
  assert.ok((await api('knowledge')).documents.every((d) => d.status === 'pending'))
})
