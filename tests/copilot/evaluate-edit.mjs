// Opt-in only, outside the CI test glob. Budget: one DeepSeek chat request.
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluationGateway } from './evaluation-gateway.mjs'
import { lab } from './fixture.mjs'
import { scoreEdit } from './edit-sample.mjs'
test('A01 · 仅验证一次 DeepSeek 门槛调整提案，不应用', async (t) => {
  assert.ok(
    process.argv.includes('--one-request') && process.argv.includes('--deepseek'),
    '需要明确选择 DeepSeek 和单次调用预算',
  )
  const modelGateway = evaluationGateway()
  assert.equal(modelGateway.provider, 'deepseek')
  const score = await scoreEdit(await lab(t, { modelGateway }))
  t.diagnostic(JSON.stringify(score))
  assert.equal(score.hit, true)
})
