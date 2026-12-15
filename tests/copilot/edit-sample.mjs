import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { contracts } from './fixture.mjs'

// One predefined prompt and one complete-document oracle. Never apply the proposal.
export async function scoreEdit({ api, draft, ask }) {
  const saved = await draft(contracts.template('reward'), contracts.rewardBrief)
  const original = structuredClone(saved.document)
  const expected = structuredClone(original)
  expected.definition.nodes.find((n) => n.id === 'condition').config.when.rules[1].value = 15000
  const session = await api('ai/sessions', { workflowId: saved.id })
  const result = (
    await ask(session, {
      source: 'model',
      revision: 1,
      document: original,
      instruction: '只把金额门槛调到 150 元',
    })
  ).at(-1)
  const calls = await api('ai/calls')
  assert.equal(calls.length, 1)
  const { model, providerId, inputTokens, outputTokens, elapsedMs, status } = calls[0]
  assert.deepEqual(await api('workflows/' + saved.id), saved)
  assert.deepEqual(await api('approvals'), [])
  assert.deepEqual(await api('executions'), [])
  const parsed = result?.type === 'done' && !!result.patch
  return {
    model,
    providerId,
    inputTokens,
    outputTokens,
    elapsedMs,
    status,
    parsed,
    hit: parsed && isDeepStrictEqual(result.patch.after, expected),
  }
}
