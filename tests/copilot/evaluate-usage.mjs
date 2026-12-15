// Explicit opt-in, one synthetic Copilot request. Observe the original response independently of the adapter.
import test from 'node:test'
import assert from 'node:assert/strict'
import { lab } from './fixture.mjs'
import { evaluationGateway } from './evaluation-gateway.mjs'

async function observe(response) {
  const frames = (await response.text())
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
  assert.ok(frames.pop() === '[DONE]')
  let providerId, usage
  for (const data of frames) {
    const frame = JSON.parse(data)
    if (frame.id) providerId = frame.id
    if (frame.usage) usage = frame.usage
  }
  return {
    providerId,
    input: usage?.prompt_tokens ?? null,
    output: usage?.completion_tokens ?? null,
  }
}

test('X03 · 单独时间窗比对 DeepSeek 原始流与应用调用审计', async (t) => {
  const modelGateway = evaluationGateway()
  assert.equal(modelGateway.provider, 'deepseek')
  const { api, ask, draft } = await lab(t, { modelGateway })
  const workflow = await draft()
  const session = await api('ai/sessions', { workflowId: workflow.id })
  assert.deepEqual(await api('ai/calls'), [])
  const original = globalThis.fetch
  const wire = []
  const started = new Date().toISOString()
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const res = await original(url, init)
    if (String(url) === 'https://api.deepseek.com/chat/completions') {
      wire.push({
        id: init.headers['X-Request-Id'],
        observed: observe(res.clone()).catch(() => null),
      })
    }
    return res
  })
  const events = await ask(session, {
    source: 'model',
    revision: 1,
    document: workflow.document,
    instruction: '请用一句话解释本流程的触发条件，不做修改。',
  })
  assert.equal(events.at(-1).type, 'done')
  const calls = await api('ai/calls')
  assert.equal(wire.length, 1)
  assert.equal(calls.length, 1)
  const audit = calls[0],
    raw = await wire[0].observed
  assert.ok(raw?.providerId)
  assert.equal(audit.id, wire[0].id)
  assert.equal(audit.id, events.at(-1).call.id)
  assert.equal(audit.providerId, raw.providerId)
  assert.equal(audit.attempt, 1)
  assert.equal(audit.status, 'completed')
  for (const [key, n] of [
    ['inputTokens', raw.input],
    ['outputTokens', raw.output],
  ]) {
    assert.equal(audit[key], n === null ? null : String(n))
    assert.equal(events.at(-1).call[key] ?? null, n)
  }
  assert.ok(!JSON.stringify(calls).includes(process.env.DEEPSEEK_API_KEY))
  console.log(JSON.stringify({ started, ended: new Date().toISOString(), raw, audit }))
})
