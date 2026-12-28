import assert from 'node:assert/strict'
import test from 'node:test'
import { lab, contracts as c, modelReplies } from './fixture.mjs'

const risk = {
  nodeId: 'coupon',
  relatedId: 'condition',
  level: 'risk',
  title: '跨日重复领取',
  impact: '同一会员连续两天各有一笔达标订单时可领取两次。',
  advice: '确认是否按日限领，用跨日订单复测。',
}
const suggestion = {
  nodeId: 'condition',
  level: 'suggestion',
  title: '核对实付门槛',
  impact: '恰好 100 元的订单未达标。',
  advice: '用 99.99、100 和 100.01 元三笔订单复测。',
}

async function setup(t) {
  const f = await lab(t)
  const saved = await f.draft(c.template('reward'), '旧版活动要求不发送给模型')
  const session = await f.api('ai/sessions', { workflowId: saved.id })
  const document = structuredClone(saved.document)
  document.definition.nodes.find((node) => node.id === 'coupon').config.limit = 'day'
  document.definition.nodes.find(
    (node) => node.id === 'condition',
  ).config.when.rules[1].operator = 'gt'
  const input = { instruction: '检查流程', source: 'audit', document, revision: saved.revision }
  return { ...f, saved, session, input }
}

test('一键审核仅发送未保存的流程定义，返回可定位的建议且不修改流程', async (t) => {
  const { input, saved, session, db, ask, api, gateway } = await setup(t)
  await db.query(
    "INSERT INTO ai_messages(session_id,revision,instruction,source,status,answer) VALUES ($1,1,'旧问题','model','completed','旧回复')",
    [session.id],
  )
  const requests = []
  const findings = [risk, suggestion]
  await gateway((body, frame) => {
    requests.push(body)
    const content = JSON.stringify({ findings })
    frame({ choices: [{ delta: { content }, finish_reason: 'stop' }] })
  })
  const events = await ask(session, input)
  const done = events.at(-1)
  assert.equal(done.type, 'done')
  assert.deepEqual(done.findings, findings)
  assert.equal(done.patch, undefined)
  assert.equal(done.call.promptVersion, 'flow-audit-v1')
  assert.equal(requests.length, 1)
  const [{ messages, tools }] = requests
  assert.deepEqual(
    messages.map((m) => m.role),
    ['system', 'user'],
  )
  assert.deepEqual(JSON.parse(messages[1].content), { definition: input.document.definition })
  assert.doesNotMatch(JSON.stringify(messages), /旧版活动|旧问题|旧回复/)
  assert.equal(tools, undefined)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
  assert.deepEqual(await db.query('SELECT id FROM simulation_runs'), [])
  assert.deepEqual(await db.query('SELECT id FROM ai_messages WHERE proposal IS NOT NULL'), [])
  const calls = await api('ai/calls')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].id, done.call.id)
  assert.equal(calls[0].messageId, done.messageId)
  assert.deepEqual(await api('ai/calls', undefined, 'other'), [])
})

test('未发现风险时明确返回空结果，审核内容不进入普通会话历史', async (t) => {
  const { input, session, ask, gateway } = await setup(t)
  const requests = []
  await gateway((body, frame) => {
    requests.push(body)
    const content = requests.length === 1 ? '{"findings":[]}' : '按支付事件触发。'
    frame({ choices: [{ delta: { content }, finish_reason: 'stop' }] })
  })
  const result = (await ask(session, input)).at(-1)
  assert.equal(result.type, 'done')
  assert.deepEqual(result.findings, [])
  await ask(session, { ...input, instruction: '触发方式是什么？', source: 'model' })
  assert.doesNotMatch(JSON.stringify(requests[1].messages), /检查流程|findings/)
})

test('模型返回非法或残缺内容时整批拒绝，保留调用记录，不能生成提案', async (t) => {
  const { input, session, ask, api, db, gateway } = await setup(t)
  const invalid = [
    '{"findings":',
    JSON.stringify({ findings: [risk], updates: [] }),
    ...[
      { nodeId: 'missing' },
      { relatedId: 'missing' },
      { relatedId: 'coupon' },
      { level: 'error' },
      { impact: ' ' },
      { advice: '' },
      { title: 'X'.repeat(1000) },
      { patch: {} },
    ].map((change) => JSON.stringify({ findings: [suggestion, { ...risk, ...change }] })),
    { kind: 'face', couponFen: 5000 },
  ]
  await modelReplies(gateway, ...invalid)
  for (const reply of invalid) {
    const events = await ask(session, input)
    const last = events.at(-1)
    assert.equal(last.type, 'error', String(reply))
    assert.ok(last.call)
    assert.ok(events.every((e) => !e.patch && !e.findings && e.type !== 'text'))
  }
  assert.equal((await api('ai/calls')).length, invalid.length)
  assert.deepEqual(
    await db.query(
      "SELECT id FROM ai_messages WHERE status <> 'failed' OR proposal IS NOT NULL OR answer IS NOT NULL",
    ),
    [],
  )
})

test('审核期间另一个页面保存新修订，丢弃过期结果并记录调用', async (t) => {
  const { input, saved, session, ask, api, gateway } = await setup(t)
  await gateway(async (_, frame) => {
    await api(
      'workflows/' + saved.id + '/draft',
      {
        title: saved.title,
        brief: '新活动',
        document: saved.document,
        baseRevision: saved.revision,
      },
      'operator',
      'PUT',
    )
    frame({
      choices: [
        { delta: { content: JSON.stringify({ findings: [risk] }) }, finish_reason: 'stop' },
      ],
    })
  })
  const last = (await ask(session, input)).at(-1)
  assert.equal(last.type, 'error')
  assert.match(last.text, /修订/)
  assert.equal(last.findings, undefined)
  assert.equal(last.call.status, 'completed')
  assert.equal((await api('workflows/' + saved.id)).revision, 2)
})
