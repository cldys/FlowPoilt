// A single opt-in model tool call. Never approve, publish or start an execution.
import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, contracts } from './fixture.mjs'
import { evaluationGateway } from './evaluation-gateway.mjs'

function assertRewardGraph(graph) {
  assert.deepEqual(contracts.validateGraph(graph), [])
  const next = (node, port = 'next') => {
    const edges = graph.edges.filter((e) => e.source === node.id && e.sourcePort === port)
    assert.equal(edges.length, 1)
    return graph.nodes.find((n) => n.id === edges[0].target)
  }
  const paid = graph.nodes.find((n) => n.type === 'paid')
  assert.ok(paid, '订单支付成功时触发')
  const user = next(paid)
  assert.equal(user.type, 'user')
  // One combined condition and two successive checks are equivalent here.
  const checks = []
  let node = next(user)
  while (node.type === 'condition') {
    const { logic, rules } = node.config.when
    if (rules.length > 1) assert.equal(logic, 'and')
    checks.push(...rules)
    assert.equal(next(node, 'no').type, 'end')
    node = next(node, 'yes')
  }
  assert.equal(checks.length, 2)
  assert.deepEqual(
    new Set(checks),
    new Set([
      { field: user.id + '.isMember', operator: 'eq', value: true },
      { field: paid.id + '.paidAmountFen', operator: 'gte', value: 10000 },
    ]),
  )
  assert.equal(node.type, 'coupon')
  assert.equal(node.config.amountFen, 2000)
  assert.equal(node.config.limit, 'campaign')
  assert.equal(next(node).type, 'end')
}

test('T01 · DeepSeek 工具流生成满额礼，未确认前原稿不变', async (t) => {
  const modelGateway = evaluationGateway()
  assert.equal(modelGateway.provider, 'deepseek')
  const { draft, api, ask, db } = await lab(t, { modelGateway })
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
  assert.equal(status, 'completed')
  assert.equal(events.at(-1).type, 'done')
  assert.ok(events.at(-1).patch, '未获得完整的结构化提案')
  assertRewardGraph(events.at(-1).patch.after.definition)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
  assert.deepEqual(await api('approvals'), [])
  assert.deepEqual(await api('executions'), [])
  assert.deepEqual(await db.query('SELECT * FROM demo_actions'), [])
})
