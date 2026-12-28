import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from './fixture.mjs'
test('DeepSeek 显式启用，密钥只发往固定端点，本地模型不携带鉴权', async (t) => {
  const prior = { ...process.env }
  t.after(() => {
    for (const name of ['DEEPSEEK_API_KEY', 'FLOWPILOT_AI_PROVIDER', 'DEEPSEEK_MODEL']) {
      if (prior[name] === undefined) delete process.env[name]
      else process.env[name] = prior[name]
    }
  })
  delete process.env.DEEPSEEK_API_KEY
  process.env.FLOWPILOT_AI_PROVIDER = 'deepseek'
  assert.throws(() => database.modelGateway(), /配置/)
  process.env.DEEPSEEK_API_KEY = 'synthetic-test-only'
  process.env.DEEPSEEK_MODEL = 'deepseek-flash'
  const cloud = database.modelGateway()
  let requests = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests++
    assert.equal(init.redirect, 'error')
    if (requests === 1) {
      assert.equal(url, 'https://api.deepseek.com/chat/completions')
      assert.ok(init.headers.Authorization === 'Bearer synthetic-test-only')
      assert.equal(JSON.parse(init.body).thinking.type, 'disabled')
      assert.ok(JSON.parse(init.body).max_tokens >= 2048)
    } else {
      assert.ok(url.startsWith('http://127.0.0.1:'))
      assert.equal(init.headers.Authorization, undefined)
    }
    return new Response(
      'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    )
  })
  const logs = []
  for (const gateway of [cloud, { port: 1234, model: 'lab' }]) {
    await database.requestModel(gateway, {
      messages: [],
      promptVersion: 'flow-audit-v1',
      attempt: 1,
      log: async (c) => logs.push(c),
    })
  }
  assert.equal(requests, 2)
  assert.ok(!JSON.stringify({ cloud, logs }).includes('synthetic-test-only'))
  process.env.FLOWPILOT_AI_PROVIDER = 'off'
  assert.equal(database.modelGateway(), undefined)
})
