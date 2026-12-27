import test from 'node:test'
import assert from 'node:assert/strict'
import { database, lab } from './fixture.mjs'

test('工作台知识库可独立访问，管理员上传后刷新仍可看到索引进度', async (t) => {
  const { browser, db, api } = await lab(t)
  const page = await browser(null, 'admin', '')
  const tab = page.getByRole('navigation').getByRole('button', { name: '知识库' })
  await tab.click()
  await page.getByRole('tab', { name: '文档管理' }).click()
  await page.getByText('暂无可见文档').waitFor()
  assert.equal(new URL(page.url()).hash, '#/knowledge')
  assert.equal(await tab.getAttribute('aria-pressed'), 'true')
  assert.equal(await page.getByLabel('索引方式').count(), 0)
  await page.getByLabel('导入文本文件').setInputFiles({
    name: '会员规则.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('会员每月可领取一张优惠券。'),
  })
  await page.locator('input[value="会员规则.txt"]').waitFor()
  assert.equal(
    await page.getByLabel('原文', { exact: true }).inputValue(),
    '会员每月可领取一张优惠券。',
  )
  assert.equal(await page.getByLabel('可见范围').inputValue(), 'private')
  await page.getByRole('button', { name: '上传并索引' }).click()
  await page.getByText(/已提交/).waitFor()
  await page.getByText(/仅自己 · 等待索引 · 本地/).waitFor()
  assert.equal(await page.getByLabel('文档名称').inputValue(), '')
  await page.reload()
  await page.getByRole('tab', { name: '文档管理' }).click()
  await page.getByText('会员规则.txt').waitFor()
  await database.indexNextDocument(db)
  await page.getByText(/仅自己 · 可检索 · 本地/).waitFor()
  assert.equal((await api('knowledge')).documents.length, 0)
})

test('运营从导航只能查看公开文档，无编排权限者直达知识库也不能读取', async (t) => {
  const { browser, api, http } = await lab(t)
  await api('knowledge', { title: '对外活动', body: '活动一', visibility: 'public' }, 'admin')
  await api('knowledge', { title: '内部活动', body: '活动二', visibility: 'private' }, 'admin')
  const page = await browser(null, 'operator', '')
  const nav = page.getByRole('navigation')
  await nav.getByRole('button', { name: '知识库' }).click()
  await page.getByRole('tab', { name: '文档管理' }).click()
  await page.getByText('对外活动').waitFor()
  assert.equal(await page.getByText('内部活动').count(), 0)
  assert.equal(await page.getByLabel('导入文本文件').count(), 0)
  assert.equal(await page.getByRole('button', { name: /上传/ }).count(), 0)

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

test('知识库加载和上传失败均可重试，保留待上传内容并防止重复提交', async (t) => {
  const { browser, api } = await lab(t)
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
  const title = page.getByLabel('文档名称')
  const body = page.getByLabel('原文', { exact: true })
  await title.fill('消费积分')
  await body.fill('消费一元积一分。')
  await page.getByLabel('可见范围').selectOption('public')
  await page.route('**/api/knowledge', fail, { times: 1 })
  const submit = page.getByRole('button', { name: '上传并索引' })
  await submit.click()
  await page
    .getByRole('alert')
    .filter({ hasText: /上传失败/ })
    .waitFor()
  assert.equal(await title.inputValue(), '消费积分')
  assert.equal(await body.inputValue(), '消费一元积一分。')
  await submit.dblclick()
  await page.getByText(/工作区公开 · 等待索引 · 本地/).waitFor()
  assert.equal((await api('knowledge')).documents.length, 1)
})

test('文档刷新失败保留未上传的草稿，权限撤销后隐藏旧文档和表单', async (t) => {
  const { browser, api, db, actors } = await lab(t)
  await api(
    'knowledge',
    { title: '私有规则', body: '会员奖励', visibility: 'private' },
    'admin',
  )
  await database.indexNextDocument(db)
  const page = await browser(null, 'admin', 'knowledge')
  await page.getByRole('tab', { name: '文档管理' }).click()
  const doc = page.getByText('私有规则')
  await doc.waitFor()
  const title = page.getByLabel('文档名称')
  const body = page.getByRole('textbox', { name: '原文' })
  await title.fill('待上传规则')
  await body.fill('会员奖励升级。')
  const refresh = page.getByRole('button', { name: '刷新文档' })
  await page.route('**/api/knowledge', (route) => route.fulfill({ status: 503 }), { times: 1 })
  await refresh.click()
  await page
    .getByRole('alert')
    .filter({ hasText: /加载失败/ })
    .waitFor()
  await page.getByRole('button', { name: /重试/ }).click()
  await doc.waitFor()
  assert.equal(await title.inputValue(), '待上传规则')
  assert.equal(await body.inputValue(), '会员奖励升级。')

  await db.query('DELETE FROM user_roles WHERE user_id=$1', [actors.admin.id])
  await refresh.click()
  await page.getByRole('alert').filter({ hasText: /权限/ }).waitFor()
  assert.equal(await doc.count(), 0)
  assert.equal(await title.count(), 0)
})
