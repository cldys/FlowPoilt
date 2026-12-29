// Opt in with --deepseek. Only the synthetic definitions and rules below are sent.
import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, contracts as c } from './fixture.mjs'
import { evaluationGateway } from './evaluation-gateway.mjs'

const custom =
  '帮我生成新流程，订单支付成功时，实付满 80 元赠送 35 积分，否则发送短信“感谢您的支持”，两条分支分别结束。'
const compare = (original, patch, edits) => {
  const expected = structuredClone(original)
  for (const [id, values] of Object.entries(edits))
    Object.assign(expected.definition.nodes.find((n) => n.id === id).config, values)
  assert.deepEqual(patch?.after, expected)
}

test('真实模型 · 跨场景编排和流程审核不覆盖草稿', async (t) => {
  const modelGateway = evaluationGateway()
  assert.equal(modelGateway.provider, 'deepseek')
  const { api, draft, ask, db } = await lab(t, { modelGateway })
  const welcome = c.template('welcome')
  const cases = [
    {
      label: '注册转化口语改券',
      instruction: '把 发放优惠券的 金额 调整到100',
      check: ({ patch }) => compare(welcome, patch, { coupon: { amountFen: 10000 } }),
    },
    {
      label: '注册转化只读审核',
      instruction: '检查流程',
      source: 'audit',
      check: ({ patch, findings }) => {
        assert.equal(patch, undefined)
        assert.ok(Array.isArray(findings))
        for (const finding of findings)
          assert.ok(welcome.definition.nodes.some((node) => node.id === finding.nodeId))
      },
    },
    {
      label: '多节点局部调整',
      instruction: '等待改成 24 小时，赠送积分增加到 300 分，保持其余配置。',
      check: ({ patch }) =>
        compare(welcome, patch, { delay: { duration: 24 }, points: { points: 300 } }),
    },
    {
      label: '空画布自定义条件与分支',
      document: c.emptyDocument(),
      instruction: custom,
      check: ({ patch }) => {
        const graph = patch?.after.definition
        assert.ok(graph)
        assert.deepEqual(c.validateGraph(graph), [])
        const next = (node, port = 'next') =>
          graph.nodes.find(
            (n) =>
              n.id ===
              graph.edges.find((e) => e.source === node.id && e.sourcePort === port)?.target,
          )
        const paid = graph.nodes.find((n) => n.type === 'paid')
        const branch = next(paid)
        assert.equal(branch.type, 'condition')
        assert.deepEqual(branch.config.when.rules, [
          { field: paid.id + '.paidAmountFen', operator: 'gte', value: 8000 },
        ])
        assert.equal(next(branch, 'yes').config.points, 35)
        assert.equal(next(branch, 'no').config.message, '感谢您的支持')
        assert.equal(graph.nodes.length, 6)
      },
    },
  ]
  for (const { label, document = welcome, instruction, source = 'model', check } of cases) {
    await t.test(label, async () => {
      const saved = await draft(document)
      const session = await api('ai/sessions', { workflowId: saved.id })
      const events = await ask(session, {
        source,
        document,
        instruction,
        revision: saved.revision,
      })
      const last = events.at(-1)
      const answer = events
        .slice(events.findLastIndex((e) => e.type === 'discardText') + 1)
        .filter((e) => e.type === 'text' || e.type === 'error')
        .map((e) => e.text)
        .join('')
      const { model, promptVersion, status, inputTokens, outputTokens, elapsedMs } =
        last.call ?? {}
      console.log(
        JSON.stringify({
          label,
          model,
          promptVersion,
          status,
          inputTokens,
          outputTokens,
          elapsedMs,
          answer: answer.slice(0, 350),
          findings: last.findings,
          changes: last.patch?.changes.map((m) => [m.label, m.to]),
        }),
      )
      assert.deepEqual(await api('workflows/' + saved.id), saved)
      assert.equal(status, 'completed')
      assert.equal(promptVersion, source === 'audit' ? 'flow-audit-v1' : 'copilot-v5')
      assert.equal(last.type, 'done')
      check(last)
    })
  }
  assert.equal((await api('ai/calls')).length, cases.length)
  assert.deepEqual(await api('approvals'), [])
  assert.deepEqual(await api('executions'), [])
  assert.deepEqual(await db.query('SELECT * FROM demo_actions'), [])
})
