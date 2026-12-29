import test from 'node:test'
import assert from 'node:assert/strict'
import { lab } from './fixture.mjs'

const frame = (value) => 'data: ' + JSON.stringify(value) + '\n\n'
const text = (content, finish_reason = null) =>
  frame({ id: 'model-call', choices: [{ delta: { content }, finish_reason }] })
const done = 'data: [DONE]\n\n'

test('错误提示区分服务拒绝、截断和格式问题，明细不暴露原始错误或参数', async (t) => {
  const { draft, api, ask, db } = await lab(t, {
    modelGateway: { port: 1, model: 'fixture' },
  })
  const saved = await draft()
  const session = await api('ai/sessions', { workflowId: saved.id })
  const input = {
    source: 'model',
    document: saved.document,
    revision: 1,
    instruction: '解释流程',
  }
  const original = globalThis.fetch
  let response
  t.mock.method(globalThis, 'fetch', async (url, init) =>
    url === 'http://127.0.0.1:1/v1/chat/completions' ? response : original(url, init),
  )
  const malformedTool = frame({
    choices: [
      {
        delta: {
          tool_calls: [{ index: 0, function: { name: 'propose', arguments: '{SECRET' } }],
        },
        finish_reason: 'tool_calls',
      },
    ],
  })
  const cases = [
    [401, 'authentication', /认证/],
    [402, 'insufficient_balance', /余额/],
    [429, 'rate_limit', /频繁|限流/],
    [504, 'timeout', /超时/],
    [500, 'provider_error', /模型服务/],
    [200, 'interrupted', /中断/, text('未完')],
    [200, 'invalid_response', /格式/, malformedTool + done],
    [200, 'output_limit', /输出.*上限/, text('未完', 'length') + done],
    [200, 'content_limit', /过长/, text('x'.repeat(262145), 'stop') + done],
    [200, 'stream_limit', /过长/, ':' + 'x'.repeat(4194304) + '\n' + done],
  ]
  for (const [status, code, hint, body = '{"error":{"message":"SECRET"}}'] of cases) {
    response = new Response(body, { status })
    // The malformed proposal must arrive on a turn where that tool is available.
    const events = await ask(
      session,
      code === 'invalid_response' ? { ...input, instruction: '把金额门槛改为 150 元' } : input,
    )
    const result = events.at(-1)
    assert.equal(result.type, 'error', code)
    assert.match(result.text, hint)
    assert.equal(result.call.diagnostics.errorCode, code)
    assert.equal(result.call.diagnostics.httpStatus, status)
    assert.doesNotMatch(JSON.stringify(events), /SECRET/)
    const [latest] = await api('ai/calls')
    assert.equal(latest.id, result.call.id)
    assert.deepEqual(latest.diagnostics, result.call.diagnostics)
    assert.doesNotMatch(JSON.stringify(latest), /SECRET/)
  }
  assert.deepEqual(await api('ai/calls', undefined, 'other'), [])
  assert.deepEqual(
    await db.query(
      "SELECT count(*)::int AS n FROM ai_messages WHERE status='failed' AND answer IS NULL AND proposal IS NULL",
    ),
    [{ n: cases.length }],
  )
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})

test('半截回复只到本轮，下一次调用不带入失败文本，诊断列撤回后历史仍可升级', async (t) => {
  const { draft, api, ask, db, gateway } = await lab(t)
  const saved = await draft()
  const session = await api('ai/sessions', { workflowId: saved.id })
  const input = {
    source: 'model',
    document: saved.document,
    revision: 1,
    instruction: '解释流程',
  }
  const requests = []
  const partial =
    text('部分回复') +
    frame({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 3 } })
  await gateway((body, frame, res) => {
    requests.push(body)
    if (requests.length === 1) return res.end(partial)
    frame({ choices: [{ delta: { content: '完整回复' }, finish_reason: 'stop' }] })
  })
  const first = (await ask(session, input)).at(-1)
  assert.equal(first.type, 'error')
  assert.deepEqual(first.call.diagnostics, {
    contentChars: 4,
    streamChars: partial.length,
    done: false,
    httpStatus: 200,
    errorCode: 'interrupted',
  })
  assert.equal(first.call.outputTokens, 3)
  const second = (await ask(session, { ...input, instruction: '总结' })).at(-1)
  assert.equal(second.type, 'done')
  assert.equal(second.call.diagnostics.done, true)
  assert.equal(second.call.diagnostics.finishReason, 'stop')
  assert.doesNotMatch(JSON.stringify(requests[1]), /部分回复|解释流程/)
  const before = await api('ai/calls')
  const migration = db.migrations.findIndex(
    (m) => m.constructor.name === 'CallDiagnostics1797292815000',
  )
  assert.ok(migration >= 0)
  for (let i = migration; i < db.migrations.length; i++) await db.undoLastMigration()
  assert.deepEqual(
    await db.query("SELECT DISTINCT to_jsonb(c) ? 'diagnostics' AS present FROM ai_calls c"),
    [{ present: false }],
  )
  await db.runMigrations()
  assert.deepEqual(
    await api('ai/calls'),
    before.map((row) => ({ ...row, diagnostics: null })),
  )
})
