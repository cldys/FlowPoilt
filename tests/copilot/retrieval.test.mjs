import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, database, send } from './fixture.mjs'

const k1 = {
  title: '会员活动',
  body: '普通赠券金额为 10 元券。\n仅会员实付满 100 元赠 20 元券。',
  visibility: 'public',
  cloud: true,
}
function simulated(t, options = {}) {
  const names = [
    'DEEPSEEK_API_KEY',
    'DASHSCOPE_API_KEY',
    'DASHSCOPE_REGION',
    'FLOWPILOT_RETRIEVAL_PROVIDER',
    'DEEPSEEK_MODEL',
  ]
  const prev = names.map((name) => process.env[name])
  t.after(() =>
    names.forEach((name, i) => {
      if (prev[i] === undefined) delete process.env[name]
      else process.env[name] = prev[i]
    }),
  )
  process.env.DEEPSEEK_API_KEY = 'synthetic-chat'
  process.env.DASHSCOPE_API_KEY = 'synthetic-vector'
  process.env.DASHSCOPE_REGION = 'cn-beijing'
  process.env.DEEPSEEK_MODEL = 'deepseek-flash'
  process.env.FLOWPILOT_RETRIEVAL_PROVIDER = 'dashscope'
  const original = globalThis.fetch
  const sent = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).startsWith('http://127.0.0.1:')) return original(url, init)
    const body = JSON.parse(init.body)
    sent.push(body)
    assert.equal(init.redirect, 'error')
    if (url === 'https://api.deepseek.com/chat/completions') {
      assert.ok(init.headers.Authorization === 'Bearer synthetic-chat')
      if (!body.tools) await options.onSelect?.()
      const delta = body.tools
        ? {
            tool_calls: [{ index: 0, function: { name: 'search_knowledge', arguments: '{}' } }],
          }
        : { content: JSON.stringify({ choice: options.choice ?? 1 }) }
      const finish_reason = body.tools ? 'tool_calls' : 'stop'
      return new Response(
        'data: ' +
          JSON.stringify({ choices: [{ delta, finish_reason }] }) +
          '\n\ndata: [DONE]\n\n',
      )
    }
    assert.ok(init.headers.Authorization === 'Bearer synthetic-vector')
    if (body.model === 'text-embedding-v4') {
      assert.equal(url, 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings')
      assert.ok(body.input.length <= 10)
      const data = body.input
        .map((_, index) => ({
          index,
          embedding: Array(options.badBatch === sent.length ? 480 : 512).fill(1),
        }))
        .reverse()
      return Response.json({ data, usage: { total_tokens: 13 } })
    }
    assert.equal(
      url,
      'https://dashscope.aliyuncs.com/api/v1/services/rerank/text-rerank/text-rerank',
    )
    assert.equal(body.model, 'qwen3-rerank')
    const results = body.input.documents.map((p, index) => ({
      index: options.duplicate ? 0 : index,
      relevance_score: p.includes('20 元') ? 0.9 : 0.1,
    }))
    return Response.json({ output: { results }, request_id: 'synthetic-rank' })
  })
  return {
    retrieval: database.retrievalProvider(),
    modelGateway: database.deepSeekGateway(),
    sent,
  }
}
test('本地历史不出站，百炼只重排有权读取的候选，异常索引不生成答案', async (t) => {
  const options = {}
  const cloud = simulated(t, options)
  const { seedKnowledge, api, db, http, draft, ask } = await lab(t, cloud)
  const upload = (doc) => seedKnowledge(doc)
  const query = { question: '赠券金额是多少' }
  await upload({ ...k1, cloud: false, body: '本机保留，赠送 40 元券。' })
  await database.indexNextDocument(db, cloud.retrieval)
  await upload({ ...k1, visibility: 'private', body: '保密赠送 30 元券。' })
  assert.equal(await database.indexNextDocument(db), false)
  await database.indexNextDocument(db, cloud.retrieval)
  assert.equal((await api('knowledge/search', query))[0].quote, '本机保留，赠送 40 元券。')
  assert.equal(cloud.sent.length, 1)
  await upload(k1)
  await database.indexNextDocument(db, cloud.retrieval)
  const rows = await api('knowledge/search', query)
  assert.match(rows[0].quote, /20 元/)
  assert.equal(rows[0].rerankScore, 0.9)
  assert.ok(!JSON.stringify(cloud.sent.slice(1)).match(/本机保留|保密/))
  const usage = await api('knowledge/calls')
  assert.deepEqual(
    usage.map((c) => c.kind),
    ['rerank', 'query'],
  )
  assert.equal(usage[0].tokens, null)
  assert.equal(usage[1].tokens, 13)
  assert.deepEqual(await api('knowledge/calls', undefined, 'other'), [])
  assert.ok(!JSON.stringify(usage).includes('synthetic-vector'))
  options.duplicate = true
  assert.equal((await http('knowledge/search', query)).status, 503)
  assert.equal((await api('knowledge/calls'))[0].status, 'failed')
  options.duplicate = false
  options.choice = 99
  const flow = await draft()
  const session = await api('ai/sessions', { workflowId: flow.id })
  const input = {
    source: 'model',
    instruction: query.question,
    document: flow.document,
    revision: 1,
  }
  assert.equal((await ask(session, input)).at(-1).type, 'error')
  assert.ok(!JSON.stringify(cloud.sent.at(-1)).match(/本机保留|保密/))
  options.duplicate = true
  const failed = await ask(session, input)
  assert.equal(failed.at(-1).type, 'error')
  assert.match(failed.at(-1).text, /百炼检索/)
  assert.ok(!failed.some((event) => event.type === 'text' || event.patch || event.citations))
  const n = cloud.sent.length
  for (const source of ['demo', 'cases', 'knowledge']) {
    const rejected = await http('ai/sessions/' + session.id + '/messages', { ...input, source })
    assert.equal(rejected.status, 400)
  }
  assert.equal(cloud.sent.length, n)
})
test('百炼分批索引返回维度错误时整篇回滚，失败尝试保留，旧文档可跨迁移读回', async (t) => {
  const cloud = simulated(t, { badBatch: 2 })
  const { seedKnowledge, db, api } = await lab(t, cloud)
  const doc = await seedKnowledge({ ...k1, body: Array(11).fill('验收片段').join('\n') })
  await database.indexNextDocument(db, cloud.retrieval)
  assert.deepEqual(
    cloud.sent.map((b) => b.input.length),
    [10, 1],
  )
  assert.equal((await api('knowledge/' + doc.id, undefined, 'admin')).status, 'failed')
  assert.deepEqual(await db.query('SELECT ordinal FROM knowledge_chunks'), [])
  assert.deepEqual(
    (await api('knowledge/calls', undefined, 'admin')).map((c) => c.status),
    ['failed', 'completed'],
  )
  const local = await seedKnowledge({ ...k1, cloud: false })
  await database.indexNextDocument(db)
  const migration = db.migrations.findIndex(
    (m) => m.constructor.name === 'Retrieval1797292812000',
  )
  assert.ok(migration >= 0)
  for (let i = migration; i < db.migrations.length; i++) await db.undoLastMigration()
  assert.equal((await db.query("SELECT to_regclass('knowledge_calls') AS c"))[0].c, null)
  await db.runMigrations()
  assert.equal((await api('knowledge/search', { question: '赠券金额是多少' }))[0].id, local.id)
})
test('新文档固定使用百炼，旧本机文档不外发，引用重排原句并展示 DeepSeek 调用', async (t) => {
  const cloud = simulated(t)
  const { seedKnowledge, api, db, browser } = await lab(t, cloud)
  const flow = await api('workflows', { title: '引用验证', brief: '' }, 'admin')
  const p = await browser(flow.id, 'admin', '')
  await p.getByRole('button', { name: '知识库', exact: true }).click()
  await p.getByRole('tab', { name: '文档管理' }).click()
  await p.getByText(/文档片段将发给百炼/).waitFor()
  assert.equal(await p.getByLabel('索引方式').count(), 0)
  await p.getByLabel('选择文档').setInputFiles({
    name: k1.title + '.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(k1.body),
  })
  await p.getByRole('button', { name: '确认导入' }).click()
  await p.getByText('排队中', { exact: true }).first().waitFor()
  await database.indexNextDocument(db, cloud.retrieval)
  await p.getByText('可检索', { exact: true }).first().waitFor()
  await seedKnowledge({ title: '仅本机', body: '本机保留的内部内容。' })
  await database.indexNextDocument(db, cloud.retrieval)
  await p.goto(new URL('#/workflows/' + flow.id, p.url()).href)
  await p.getByRole('button', { name: 'Copilot', exact: true }).click()
  await p
    .getByRole('log')
    .getByText(/云端问答会将问题与获准原句/)
    .waitFor()
  assert.equal(await p.getByLabel('回复来源').count(), 0)
  assert.equal(await p.getByRole('button', { name: '知识库', exact: true }).count(), 0)
  await send(p, '赠券金额是多少')
  await p.getByText(/出处 · 会员活动\.md · 第 2 段 · 百炼重排/).click()
  assert.match(await p.locator('mark').innerText(), /20 元/)
  await p.getByText(/调用明细/).click()
  await p.getByText(/deepseek-flash · citation-v1/).waitFor()
  assert.ok(!JSON.stringify(cloud.sent).includes('本机保留'))
  const calls = await api('ai/calls', undefined, 'admin')
  assert.deepEqual(calls.map((c) => c.promptVersion).sort(), ['citation-v1', 'copilot-v4'])
  assert.equal(calls[0].messageId, calls[1].messageId)
  const query = cloud.sent.find((body) => body.input?.[0] === '赠券金额是多少')
  assert.equal(query.model, 'text-embedding-v4')
})

test('助手在核对引用期间遇到文档删除，既不返回原句也不保存失效答案', async (t) => {
  const cloud = simulated(t, {
    onSelect: async () => db.query('DELETE FROM knowledge_docs WHERE id=$1', [doc.id]),
  })
  const { api, db, seedKnowledge, draft, ask } = await lab(t, cloud)
  const doc = await seedKnowledge(k1)
  await database.indexNextDocument(db, cloud.retrieval)
  const flow = await draft()
  const session = await api('ai/sessions', { workflowId: flow.id })
  const events = await ask(session, {
    source: 'model',
    instruction: '赠券金额是多少',
    document: flow.document,
    revision: 1,
  })
  assert.deepEqual(events.at(-1).citations, [])
  assert.doesNotMatch(JSON.stringify(events), /20 元券/)
  const [message] = await db.query('SELECT answer FROM ai_messages')
  assert.doesNotMatch(message.answer, /20 元券/)
})
