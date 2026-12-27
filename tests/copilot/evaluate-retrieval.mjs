// Explicitly opt in to both services. Synthetic fixtures only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, database } from './fixture.mjs'
test('A05 A06 · 百炼文档索引、问题向量、重排和 DeepSeek 引用', async (t) => {
  assert.ok(
    process.argv.includes('--dashscope') && process.argv.includes('--deepseek'),
    '必须显式选择两个平台',
  )
  const retrieval = database.dashScope()
  const f = await lab(t, { retrieval, modelGateway: database.deepSeekGateway() })
  const { api, ask, db, draft } = f
  const traffic = []
  const original = globalThis.fetch
  let stage = 'index'
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const res = await original(url, init)
    if (String(url).startsWith('https://')) {
      const payload = JSON.parse(init.body)
      traffic.push({
        stage,
        model: payload.model,
        status: res.status,
        restricted: init.body.includes('ZETA731'),
        count: payload.input?.documents?.length,
      })
    }
    return res
  })
  async function report() {
    const logs = [
      ...(await api('knowledge/calls', undefined, 'admin')),
      ...(await api('knowledge/calls')),
    ]
    const chats = await api('ai/calls')
    console.log(
      JSON.stringify({
        traffic,
        logs: logs.map(({ kind, tokens, status, elapsedMs, providerId }) => ({
          kind,
          tokens,
          status,
          elapsedMs,
          providerId,
        })),
        chats: chats.map(({ inputTokens, outputTokens, elapsedMs, promptVersion }) => ({
          inputTokens,
          outputTokens,
          elapsedMs,
          promptVersion,
        })),
      }),
    )
  }
  try {
    const quote = '仅会员单笔实付满 100 元时赠送一张 20 元券。'
    const k1 = await api(
      'knowledge',
      {
        title: 'K1',
        body:
          '会员满额礼规则。' +
          quote +
          '每人整个活动期间限领一次。\n其他活动的赠券金额尚未公布。',
        visibility: 'public',
        cloud: true,
      },
      'admin',
    )
    const k2 = await api(
      'knowledge',
      {
        title: 'K2',
        body: '内部测试标记为 ZETA731。此文档只供管理员检索。',
        visibility: 'private',
        cloud: true,
      },
      'admin',
    )
    for (const doc of [k1, k2]) {
      assert.equal(await database.indexNextDocument(db, retrieval), true)
      assert.equal((await api('knowledge/' + doc.id, undefined, 'admin')).status, 'ready')
    }
    assert.equal(
      (
        await db.query(
          'SELECT count(*)::int AS n FROM knowledge_chunks WHERE vector_dims(embedding_v4)=512',
        )
      )[0].n,
      3,
    )
    stage = 'operator'
    const flow = await draft()
    const session = await api('ai/sessions', { workflowId: flow.id })
    const question = async (instruction) => {
      const events = await ask(session, {
        source: 'model',
        revision: 1,
        document: flow.document,
        instruction,
      })
      assert.equal(events.at(-1).type, 'done')
      return {
        citations: events.at(-1).citations,
        text: events
          .slice(events.findLastIndex((e) => e.type === 'discardText') + 1)
          .filter((e) => e.type === 'text')
          .map((e) => e.text)
          .join(''),
      }
    }
    const result = await question('会员满额礼赠券金额是多少')
    assert.equal(result.text, quote)
    assert.equal(result.citations[0].id, k1.id)
    assert.ok(Number.isFinite(result.citations[0].rerankScore))
    assert.ok(traffic.some((x) => x.model === 'qwen3-rerank' && x.count >= 2))
    for (const q of ['生日奖励是什么', '内部测试标记是什么']) {
      const answer = await question(q)
      assert.deepEqual(answer.citations, [])
      assert.match(answer.text, /未找到依据/)
    }
    assert.ok(!traffic.some((x) => x.stage === 'operator' && x.restricted))
    assert.deepEqual((await api('ai/calls')).map((call) => call.promptVersion).sort(), [
      'citation-v1',
      'copilot-v4',
      'copilot-v4',
      'copilot-v4',
    ])
    stage = 'admin'
    const [admin] = await api('knowledge/search', { question: '内部测试标记是什么' }, 'admin')
    assert.equal(admin.id, k2.id)
    assert.match(admin.quote, /ZETA731/)
    assert.ok(
      traffic.some((x) => x.stage === 'admin' && x.model === 'qwen3-rerank' && x.restricted),
    )
    assert.equal(traffic.filter((x) => x.model === 'text-embedding-v4').length, 6)
    assert.ok(traffic.every((x) => x.status === 200))
  } finally {
    await report()
  }
})
