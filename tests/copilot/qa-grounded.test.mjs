import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { database, lab } from './fixture.mjs'

const modelGateway = { provider: 'deepseek', model: 'deepseek-test' }
const retrieval = {
  async embed(texts) {
    return texts.map(() => [1, ...Array(511).fill(0)])
  },
  async rank(_, texts) {
    return texts.map((_, index) => ({ index, score: 0.9 }))
  },
}

test('生成开关和跨路径同正文预览只涉及公开文档，保留同批各文件', async (t) => {
  const { api, seedKnowledge } = await lab(t, { retrieval, modelGateway })
  assert.equal((await api('knowledge')).generationEnabled, true)
  await seedKnowledge({ title: '旧/甲.md', body: '公开样文', cloud: true })
  await seedKnowledge({
    title: '旧/乙.md',
    body: '私有样文',
    cloud: true,
    visibility: 'private',
  })
  const data = new FormData()
  for (const [name, body] of [
    ['a', '公开样文'],
    ['b', '私有样文'],
    ['c', '重复'],
    ['d', '重复'],
  ])
    data.append('files', new Blob([body]), name + '.md')
  const preview = await api('knowledge/imports/preview', data, 'admin')
  assert.deepEqual(preview.added.sort(), ['a.md', 'b.md', 'c.md', 'd.md'])
  assert.deepEqual(preview.duplicates.sort(), ['a.md', 'c.md', 'd.md'])
})

async function setup(t) {
  const sent = [],
    queries = []
  const provider = {
    ...retrieval,
    async embed(texts, kind) {
      if (kind === 'query') queries.push(texts[0])
      return texts.map(() => JSON.stringify([1, ...Array(511).fill(0)]))
    },
  }
  const l = await lab(t, { retrieval: provider, modelGateway })
  const key = process.env.DEEPSEEK_API_KEY
  process.env.DEEPSEEK_API_KEY = 'test'
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = key
  })
  const base = globalThis.fetch
  const sample = '海风节入场需要预约。'
  const plan = {
    reply(input) {
      if (input.draft) return { supported: true }
      if (!input.evidence) return { query: '另一个表述' }
      return { status: 'answered', claims: [{ text: sample, sources: [1] }] }
    },
  }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (!String(url).startsWith('https://api.deepseek.com/')) return base(url, init)
    const input = JSON.parse(JSON.parse(init.body).messages.at(-1).content)
    sent.push(input)
    const reply = await plan.reply(input)
    const frame = {
      id: 'fixture',
      choices: [{ delta: { content: JSON.stringify(reply) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    }
    return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n')
  })
  async function add(title, body = sample, cloud = true) {
    const d = await l.seedKnowledge({ title, body, cloud })
    await database.indexNextDocument(l.db, provider)
    return d.id
  }
  const id = await add('海风节')
  function input(question, session, documentId) {
    return {
      question,
      requestId: randomUUID(),
      documentId,
      ...(session ? { sessionId: session.id, previousId: session.turns.at(-1).id } : {}),
    }
  }
  const ask = (data, actor = 'admin') => l.api('knowledge/ask', data, actor)
  return { ...l, sent, queries, plan, id, add, input, ask }
}

test('最新三轮合规历史仅发给 DeepSeek，幂等回放，范围变化时切断，隔离用户和诊断', async (t) => {
  const { ask, input, api, http, sent, queries, id, db } = await setup(t)
  let session
  for (let i = 1; i <= 5; i++) {
    const req = input('预约问题' + i, session)
    session = await ask(req)
    const last = session.turns.at(-1)
    assert.equal(last.answer.status, 'answered')
    assert.deepEqual(last.answer.claims[0].refs, [1])
    assert.equal(last.diagnostics.references, 1)
    assert.equal(last.diagnostics.calls[0].tokens, 12)
    assert.deepEqual(await ask(req), session)
  }
  assert.deepEqual(queries, ['预约问题1', '预约问题2', '预约问题3', '预约问题4', '预约问题5'])
  assert.deepEqual(
    sent
      .filter((r) => !r.draft)
      .at(-1)
      .history.map((r) => r.question),
    queries.slice(1, 4),
  )
  assert.equal((await http('knowledge/sessions/' + session.id)).status, 404)
  assert.equal((await http('knowledge/ask', input('接着问', session))).status, 404)
  session = await ask(input('换范围', session, id))
  assert.deepEqual(sent.filter((r) => !r.draft).at(-1).history, [])
  await ask(input('返回', session))
  assert.deepEqual(sent.filter((r) => !r.draft).at(-1).history, [])
  const own = await ask(input('运营提问'), 'operator')
  assert.equal(own.turns[0].diagnostics, undefined)
  assert.equal(
    (await api('knowledge/calls')).some((c) => c.kind === 'answer'),
    false,
  )
  await db.query('DELETE FROM knowledge_docs WHERE id=$1', [id])
  const revoked = await api('knowledge/sessions/' + session.id, null, 'admin')
  assert.ok(
    revoked.turns.every(
      (r) => r.unavailable && !r.answer && !r.citations.length && !r.diagnostics,
    ),
  )
})

test('补查一次，仅改写当前问题，失败保留已授权原文且不保存伪答案', async (t) => {
  const { ask, input, plan, http, sent, queries, db } = await setup(t)
  const session = await ask(input('预约'))
  plan.reply = (q) => (q.evidence ? { status: 'insufficient' } : { query: '潮汐时间' })
  const answer = await ask(input('几点潮涨', session))
  assert.equal(answer.turns.at(-1).answer.status, 'insufficient')
  assert.equal(answer.turns.at(-1).diagnostics.rounds, 2)
  assert.deepEqual(queries, ['预约', '几点潮涨', '潮汐时间'])
  assert.deepEqual(
    sent.find((r) => !r.evidence),
    { question: '几点潮涨' },
  )
  plan.reply = () => ({ status: 'answered', claims: [{ text: '编造', sources: [99] }] })
  const req = input('授权范围')
  const result = await http('knowledge/ask', req, 'admin')
  assert.equal(result.status, 502)
  assert.match((await result.json()).passages[0].passage, /海风节/)
  assert.equal(
    (await db.query('SELECT id FROM knowledge_turns WHERE id=$1', [req.requestId])).length,
    0,
  )
})

test('生成期间删除原文即停止，不向下一次核验发送，不回显结果', async (t) => {
  const { plan, input, http, id, sent, db } = await setup(t)
  const reply = plan.reply
  plan.reply = async (q) => {
    await db.query('DELETE FROM knowledge_docs WHERE id=$1', [id])
    return reply(q)
  }
  const result = await http('knowledge/ask', input('预约'), 'admin')
  assert.equal(result.status, 422)
  assert.equal(sent.length, 1)
  assert.doesNotMatch(await result.text(), /海风节/)
  assert.deepEqual(await db.query('SELECT id FROM knowledge_turns'), [])
})

test('本机专属不外发，混合范围本机分开展示，不能成为后续云端历史', async (t) => {
  const { add, ask, input, sent, queries } = await setup(t)
  const local = await add('本机', '本机海风节入场需要预约。', false)
  await ask(input('本机', null, local))
  assert.deepEqual(queries, [])
  assert.deepEqual(sent, [])
  const mixed = await ask(input('海风节入场需要预约'))
  assert.equal(mixed.turns[0].local[0].id, local)
  await ask(input('追问', mixed))
  assert.doesNotMatch(JSON.stringify(sent), /本机/)
  assert.deepEqual(sent.at(-1).history, [])
})

test('并发相同请求共用一次生成，进度仅本人可见，结束后及时清理', async (t) => {
  const { input, ask, http, api, sent, plan } = await setup(t)
  const req = input('预约')
  const path = 'knowledge/progress/' + req.requestId
  const reply = plan.reply
  plan.reply = async (q) => {
    assert.equal((await api(path)).stage, null)
    assert.equal((await api(path, null, 'admin')).stage, q.draft ? 'verify' : 'generate')
    return reply(q)
  }
  const [a, b] = await Promise.all([ask(req), ask(req)])
  assert.deepEqual(a, b)
  assert.equal(sent.length, 2)
  assert.equal((await api(path, null, 'admin')).stage, null)
  assert.equal((await http('knowledge/ask', { ...req, question: '更换' }, 'admin')).status, 409)
})

test('核对期间撤权，不能保存、回显答案或提供失败原文', async (t) => {
  const { input, plan, http, db, actors } = await setup(t)
  const reply = plan.reply
  plan.reply = async (q) => {
    if (q.draft) await db.query('DELETE FROM user_roles WHERE user_id=$1', [actors.admin.id])
    return reply(q)
  }
  const result = await http('knowledge/ask', input('预约'), 'admin')
  assert.equal(result.status, 403)
  assert.doesNotMatch(await result.text(), /海风节/)
  assert.deepEqual(await db.query('SELECT id FROM knowledge_turns'), [])
})

test('旧记录升级仍有原文且不进入上下文，替换后阻止沿用新旧依赖', async (t) => {
  const { api, ask, input, db, id, sent, actors, add } = await setup(t)
  const answers = db.migrations.findIndex(
    (m) => m.constructor.name === 'KnowledgeAnswers1797292818000',
  )
  assert.ok(answers >= 0)
  for (let i = db.migrations.length - 1; i >= answers; i--) await db.undoLastMigration()
  const sessionId = randomUUID()
  await db.query(
    `INSERT INTO knowledge_turns(owner_id,id,session_id,position,question,sources)
 VALUES($1,$2,$3,1,'旧问题',$4)`,
    [
      actors.admin.id,
      randomUUID(),
      sessionId,
      JSON.stringify([{ id, chunk: 1, ordinal: 1, start: 0, end: 3 }]),
    ],
  )
  await db.runMigrations()
  const legacy = await api('knowledge/sessions/' + sessionId, null, 'admin')
  assert.equal(legacy.turns[0].citations[0].quote, '海风节')
  const current = await ask(input('预约', legacy))
  assert.deepEqual(sent[0].history, [])
  await db.query('DELETE FROM knowledge_docs WHERE id=$1', [id])
  const updated = await add('海风节')
  const next = await ask(input('再问', current))
  assert.ok(
    next.turns.slice(0, 2).every((r) => r.unavailable && !r.answer && !r.citations.length),
  )
  assert.equal(next.turns[2].citations[0].id, updated)
  assert.deepEqual(sent.at(-1).history, [])
})

for (const [action, sql] of [
  ['停用账号', 'UPDATE users SET active=false WHERE id=$1'],
  ['注销登录', 'UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1'],
  ['登录过期', 'UPDATE auth_sessions SET expires_at=now() WHERE user_id=$1'],
]) {
  test('生成期间' + action + '时阻止后续外发和保存', async (t) => {
    const { plan, input, http, sent, db, actors } = await setup(t)
    const reply = plan.reply
    plan.reply = async (q) => {
      await db.query(sql, [actors.admin.id])
      return reply(q)
    }
    const result = await http('knowledge/ask', input('预约'), 'admin')
    assert.equal(result.status, 403)
    assert.equal(sent.length, 1)
    assert.doesNotMatch(await result.text(), /海风节/)
    assert.deepEqual(await db.query('SELECT id FROM knowledge_turns'), [])
  })
}

test('仅百炼的原文模式在生成查询向量期间注销，不向重排服务发送片段', async (t) => {
  let ranked = false
  const provider = {
    async embed(inputs, kind) {
      if (kind === 'query')
        await db.query('UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1', [
          actors.admin.id,
        ])
      return inputs.map(() => JSON.stringify([1, ...Array(511).fill(0)]))
    },
    async rank() {
      ranked = true
      return []
    },
  }
  const { db, actors, http, seedKnowledge } = await lab(t, { retrieval: provider })
  await seedKnowledge({ title: '海风节', body: '海风节入场需要预约。', cloud: true })
  await database.indexNextDocument(db, provider)
  const response = await http(
    'knowledge/ask',
    { question: '海风节入场需要预约吗？', requestId: randomUUID() },
    'admin',
  )
  assert.equal(response.status, 403)
  assert.equal(ranked, false)
})
