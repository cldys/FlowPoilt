// A single opt-in model tool call. Never approve, publish or start an execution.
import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, contracts } from './fixture.mjs'
import { evaluationGateway } from './evaluation-gateway.mjs'
test('T01 · DeepSeek 工具流生成满额礼，未确认前原稿不变', async (t) => {
  const modelGateway = evaluationGateway()
  assert.equal(modelGateway.provider, 'deepseek')
  const { draft, api, ask } = await lab(t, { modelGateway })
  const saved = await draft(contracts.emptyDocument(), contracts.rewardBrief)
  const session = await api('ai/sessions', { workflowId: saved.id })
  const events = await ask(session, {
    instruction: contracts.rewardBrief,
    source: 'model',
    document: saved.document,
    revision: 1,
  })
  const audit = await api('ai/calls')
  assert.equal(audit.length, 1)
  const { model, providerId, inputTokens, outputTokens, elapsedMs, status } = audit[0]
  console.log(
    JSON.stringify({ model, providerId, inputTokens, outputTokens, elapsedMs, status }),
  )
  assert.equal(events.at(-1).type, 'done')
  assert.ok(events.at(-1).patch, '未获得完整的结构化提案')
  assert.deepEqual(
    events.at(-1).patch.after.definition,
    contracts.template('reward').definition,
  )
  assert.deepEqual(await api('workflows/' + saved.id), saved)
  assert.deepEqual(await api('approvals'), [])
  assert.deepEqual(await api('executions'), [])
})
