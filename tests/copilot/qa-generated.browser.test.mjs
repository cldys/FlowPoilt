import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { database, lab } from './fixture.mjs'

test('旧会话保留原句，可查看全文并只高亮引用段落中的原句', async (t) => {
  const { browser, db, seedKnowledge, actors } = await lab(t)
  const quote = '优惠券有效期为 7 天。'
  const doc = await seedKnowledge({
    title: '活动条款.md',
    body: `其他活动。${quote}\n\n  \n${quote}仅限本次活动。\n活动说明完。`,
  })
  await database.indexNextDocument(db)
  await db.query(
    `INSERT INTO knowledge_turns(owner_id,id,session_id,position,question,document_id,sources)
     VALUES ($1,gen_random_uuid(),gen_random_uuid(),1,'旧问答',$2,$3)`,
    [
      actors.operator.id,
      doc.id,
      JSON.stringify([{ id: doc.id, chunk: 2, ordinal: 2, start: 0, end: quote.length }]),
    ],
  )
  const page = await browser(null, 'operator', 'knowledge')
  await page.getByRole('button', { name: '旧问答', exact: true }).click()
  const log = page.getByRole('log')
  await log.getByText(/活动条款.md · 第 2 段/).click()
  assert.equal(await log.locator('mark').innerText(), quote)
  assert.equal(await log.getByRole('button', { name: '查看全文' }).count(), 1)
  await log.getByRole('button', { name: '查看全文' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText(/活动说明完/).waitFor()
  assert.equal(await dialog.locator('mark').innerText(), quote)
  assert.match(
    await dialog.locator('mark').evaluate((mark) => mark.previousSibling.textContent),
    /其他活动。优惠券有效期为 7 天。/,
  )
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await log.getByText('检索详情').count(), 0)
})

// Exercise the PC at its API boundary, keeping identity, document reads and access checks real.
async function setup(t, actor = 'operator', generationEnabled = true) {
  const { browser, db, seedKnowledge } = await lab(t, { retrieval: {} })
  const local = await seedKnowledge({ title: '本机说明.md', body: '每人限领一次。' })
  const cloud = await seedKnowledge({
    title: '活动.md',
    body: '会员送优惠券。\n领取后有效期为 7 天。',
    cloud: true,
  })
  await db.query("UPDATE knowledge_docs SET status='ready'")
  const page = await browser(null, actor, '')
  await page.route('**/api/knowledge', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ json: { ...(await response.json()), generationEnabled } })
  })
  const conversation = { id: randomUUID(), turns: [] }
  const turn = {
    citations: [
      {
        id: cloud.id,
        title: cloud.title,
        ordinal: 1,
        passage: '会员送优惠券。',
        quote: '会员送优惠券。',
      },
      {
        id: cloud.id,
        title: cloud.title,
        ordinal: 2,
        passage: '领取后有效期为 7 天。',
        quote: '有效期为 7 天。',
      },
    ],
    local: [
      { id: local.id, title: local.title, ordinal: 1, passage: local.body, quote: local.body },
    ],
    answer: {
      status: 'answered',
      claims: [
        { text: '领券后七天内可用。', refs: [2] },
        { text: '适用于会员。', refs: [1] },
      ],
    },
    diagnostics: {
      vector: 17,
      lexical: 5,
      unique: 19,
      evidence: 8,
      references: 2,
      rounds: 1,
      elapsedMs: 1200,
      calls: [
        {
          kind: 'rerank',
          model: 'rerank-test',
          elapsedMs: 100,
          tokens: null,
          status: 'completed',
        },
        {
          kind: 'answer',
          model: 'deepseek-test',
          elapsedMs: 920,
          tokens: 173,
          status: 'completed',
        },
      ],
    },
    unavailable: false,
  }
  await page.route('**/api/knowledge/sessions/' + conversation.id, (route) =>
    route.fulfill({ json: conversation }),
  )
  await page.route('**/api/knowledge/ask', (route) => {
    const { requestId, question } = route.request().postDataJSON()
    conversation.turns.push({
      ...turn,
      id: requestId,
      question,
      documentId: null,
    })
    return route.fulfill({ json: conversation })
  })
  await page.getByRole('button', { name: '知识库' }).click()
  const input = page.getByLabel('输入问题')
  const log = page.getByRole('log')
  await input.waitFor()
  async function send(question) {
    await input.fill(question)
    await input.press('Enter')
    await log.getByText(question, { exact: true }).waitFor()
    await log.getByRole('status').waitFor({ state: 'detached' })
  }
  return { page, log, input, send, turn, conversation }
}

test('云端按真实阶段显示进度，生成结论逐条关联出处，管理员可核对用量', async (t) => {
  const { page, log, input, turn } = await setup(t, 'admin')
  const notice = await page.locator('#qa form').innerText()
  assert.match(notice, /百炼.*不接收历史/)
  assert.match(notice, /DeepSeek.*同会话同范围.*三轮.*云端问答/)
  assert.match(notice, /本机文档不外发/)
  const pending = Promise.withResolvers()
  const requested = Promise.withResolvers()
  await page.route('**/api/knowledge/ask', async (route) => {
    requested.resolve(route.request().postDataJSON().requestId)
    await pending.promise
    await route.fallback()
  })
  let stage = 'generate'
  await page.route('**/api/knowledge/progress/*', async (route) => {
    const id = await requested.promise
    await route.fulfill({
      json: {
        stage: route
          .request()
          .url()
          .endsWith('/' + id)
          ? stage
          : null,
      },
    })
  })
  await input.fill('优惠券能用多久？')
  await input.press('Enter')
  try {
    await log.getByRole('status').filter({ hasText: /生成/ }).waitFor()
    stage = 'verify'
    await log.getByRole('status').filter({ hasText: /核验/ }).waitFor()
    assert.equal(await input.isDisabled(), true)
    assert.doesNotMatch(await log.innerText(), /七天内/)
  } finally {
    pending.resolve()
  }
  await log.getByText('领券后七天内可用。').waitFor()
  assert.match(await log.innerText(), /本机原文.*\s+每人限领一次。/)
  assert.doesNotMatch(await log.innerText(), /有效期为 7 天|正在核验/)
  const first = log.getByRole('group', { name: '结论 1' })
  assert.match(await first.innerText(), /领券后七天内可用.*活动.md · 第 2 段/s)
  await first.getByText(/活动.md · 第 2 段/).press('Enter')
  assert.equal(await log.locator('mark:visible').innerText(), turn.citations[1].quote)
  await log.getByRole('button', { name: '查看全文' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText(/会员送优惠券/).waitFor()
  assert.equal(await dialog.locator('mark').innerText(), turn.citations[1].quote)
  await dialog.getByRole('button', { name: '关闭全文' }).click()
  await log.getByText('检索详情').click()
  const result = await log.innerText()
  assert.match(result, /向量.*17/)
  assert.match(result, /关键词.*5/)
  assert.match(result, /去重.*19/)
  assert.match(result, /rerank-test.*未知/s)
  assert.match(result, /生成.*deepseek-test.*完成.*173/s)
  assert.equal(await page.evaluate(() => document.body.scrollWidth > innerWidth), false)
})

test('证据失效时重新读取会话并保留问题，可直接重试', async (t) => {
  const { page, log, input, send, conversation } = await setup(t)
  await send('会员规则呢？')
  assert.match(await log.innerText(), /领券后七天内可用/)
  const previous = conversation.turns[0]
  conversation.turns = [
    {
      id: previous.id,
      question: previous.question,
      documentId: null,
      unavailable: true,
      citations: [],
    },
  ]
  await page.route('**/api/knowledge/ask', (route) => route.fulfill({ status: 422 }), {
    times: 1,
  })
  await input.fill('是否还能领取？')
  await input.press('Enter')
  const alert = page.getByRole('alert')
  await alert.waitFor()
  assert.match(await alert.innerText(), /文档.*变化/)
  await log.getByText(/引用已不可用/).waitFor()
  assert.doesNotMatch(await log.innerText(), /领券后七天内可用/)
  assert.doesNotMatch(await alert.innerText(), /检索范围|重新选择/)
  assert.equal(await input.inputValue(), '是否还能领取？')
  const retry = page.waitForRequest('**/api/knowledge/ask')
  await alert.getByRole('button', { name: '重试' }).click()
  const body = (await retry).postDataJSON()
  assert.equal(body.documentId, undefined)
  assert.equal(body.previousId, previous.id)
  assert.equal(body.question, '是否还能领取？')
  await log.getByRole('article').last().getByText('领券后七天内可用。').waitFor()
  assert.equal(await log.getByRole('article').count(), 2)
  assert.match(await log.getByRole('article').first().innerText(), /引用已不可用/)
  assert.equal(await alert.count(), 0)
})

test('生成异常保留可查原文，重试沿用问题和请求编号且不限定文档，运营无诊断', async (t) => {
  const { page, input, log, turn } = await setup(t)
  const requests = []
  page.on('request', (req) => {
    if (req.url().endsWith('/knowledge/ask')) requests.push(req.postDataJSON())
  })
  await page.route(
    '**/api/knowledge/ask',
    (route) =>
      route.fulfill({
        status: 502,
        json: { message: '生成失败', passages: [turn.citations[1]] },
      }),
    { times: 1 },
  )
  await input.fill('有效期呢？')
  await input.press('Enter')
  const alert = page.getByRole('alert')
  await alert.waitFor()
  assert.match(await alert.innerText(), /生成.*重试/)
  assert.equal(await input.inputValue(), '有效期呢？')
  assert.match(await log.innerText(), /有效期为 7 天/)
  assert.doesNotMatch(await log.innerText(), /未找到依据/)
  await alert.getByRole('button', { name: '重试' }).click()
  await log.getByText('领券后七天内可用。').waitFor()
  assert.equal(requests.length, 2)
  assert.ok(requests[0].requestId)
  assert.equal(requests[0].documentId, undefined)
  assert.deepEqual(requests[1], requests[0])
  assert.equal(await log.getByRole('article').count(), 1)
  assert.equal(await log.getByText('检索详情').count(), 0)
  assert.equal(await input.inputValue(), '')
})

test('澄清和缺少依据分别提示，失效证据及不合法的引用不显示生成结论', async (t) => {
  const { send, turn, log } = await setup(t)
  turn.local = []
  turn.citations = []
  turn.answer = { status: 'clarify', claims: [{ text: '您指哪一项会员活动？', refs: [] }] }
  await send('那有效期呢？')
  assert.match(await log.innerText(), /您指哪一项会员活动/)
  assert.doesNotMatch(await log.innerText(), /未找到依据/)
  turn.answer = { status: 'insufficient', claims: [] }
  await send('生日优惠呢？')
  assert.match(await log.getByRole('article').last().innerText(), /未找到依据/)
  assert.doesNotMatch(await log.innerText(), /全部可见文档|检索范围/)
  turn.answer = { status: 'answered', claims: [{ text: '不可见的结论', refs: [3] }] }
  await send('把规则列出来')
  assert.doesNotMatch(await log.innerText(), /不可见的结论/)
  turn.answer = { status: 'clarify', claims: [{ text: '已失效的内容', refs: [] }] }
  turn.unavailable = true
  await send('先前的规则呢？')
  assert.match(await log.getByRole('article').last().innerText(), /不可用/)
  assert.doesNotMatch(await log.innerText(), /已失效的内容/)
})

test('关闭生成时按文档来源区分云端和本机原文', async (t) => {
  const { page, turn, send, log } = await setup(t, 'admin', false)
  delete turn.answer
  delete turn.diagnostics
  turn.citations.push(...turn.local)
  turn.local = []
  await send('会员规则')
  assert.match(await log.innerText(), /云端原文.*会员送优惠券.*本机原文.*每人限领一次/s)
  assert.doesNotMatch(await page.locator('#qa form').innerText(), /DeepSeek/)
})

test('生成失败按来源列出原文，编辑问题后清除本次临时原文', async (t) => {
  const { page, turn, log, input } = await setup(t)
  await page.route('**/api/knowledge/ask', (route) =>
    route.fulfill({
      status: 502,
      json: { message: '生成失败', passages: [...turn.citations, ...turn.local] },
    }),
  )
  await input.fill('会员规则')
  await input.press('Enter')
  await page.getByRole('alert').waitFor()
  assert.match(await log.innerText(), /云端原文.*会员送优惠券.*本机原文.*每人限领一次/s)
  await input.fill('换一个问题')
  await page.getByRole('alert').waitFor({ state: 'detached' })
  assert.doesNotMatch(await log.innerText(), /会员送优惠券|每人限领一次/)
})

test('导入预览提示同正文并保留各文件', async (t) => {
  const { browser } = await lab(t, { retrieval: {} })
  const page = await browser(null, 'admin', 'knowledge')
  await page.getByRole('tab', { name: '文档管理' }).click()
  const files = ['甲.md', '乙.md'].map((name) => ({
    name,
    mimeType: 'text/markdown',
    buffer: Buffer.from('每月赠券。'),
  }))
  await page.getByLabel('选择文档').setInputFiles(files)
  const preview = page.getByRole('complementary', { name: '导入文档' })
  await preview.getByText('新增 2').waitFor()
  assert.match(await preview.innerText(), /正文相同/)
  await preview.getByText(/正文相同/).click()
  assert.match(await preview.innerText(), /甲.md.*乙.md/s)
  await preview.getByRole('button', { name: '取消' }).click()
  assert.doesNotMatch(await preview.innerText(), /正文相同/)
})
