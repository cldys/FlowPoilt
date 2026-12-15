import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, database, contracts as c } from './fixture.mjs'
import { activityD, evaluate } from './nodes.mjs'
function reply(frame, data) {
  frame({
    id: 'local-completion',
    choices: [{ delta: { content: JSON.stringify(data) }, finish_reason: 'stop' }],
  })
  frame({ choices: [], usage: { prompt_tokens: 70, completion_tokens: 10 } })
}
test('A07 协议模拟 · 三轮分类和文案记录来源、次数和用量，回放不重复调用', async (t) => {
  const f = await lab(t)
  const inputs = []
  const gateway = await f.gateway((body, frame) => {
    const x = JSON.parse(body.messages[1].content)
    inputs.push(x)
    reply(
      frame,
      x.config.categories ? { category: '高频' } : { text: '欢迎回来，看看最近的新动态吧。' },
    )
  })
  const result = await evaluate(f, gateway)
  assert.ok(result.every((r) => r.pass))
  assert.equal(inputs.length, 6)
  for (let i = 0; i < 6; i += 2) {
    assert.equal(inputs[i].count, 6)
    assert.match(inputs[i].config.prompt, /6 笔/)
    assert.match(inputs[i + 1].config.prompt, /高频/)
    assert.equal(inputs[i + 1].issued, false)
  }
  const calls = await f.api('ai/calls')
  assert.equal(calls.length, 6)
  assert.equal(calls[0].promptVersion, 'copy-v1')
  assert.equal(calls[1].promptVersion, 'classify-v1')
  const route = 'executions/' + calls[0].executionId
  assert.deepEqual((await f.api(route)).usage, { calls: 2, inputTokens: 140, outputTokens: 20 })
  await f.db.query(
    'UPDATE ai_calls SET input_tokens=NULL WHERE execution_id=$1 AND node_id=$2',
    [calls[0].executionId, 'copy'],
  )
  assert.deepEqual((await f.api(route)).usage, {
    calls: 2,
    inputTokens: null,
    outputTokens: 20,
  })
  assert.equal(inputs.length, 6)
})
test('A08 · 未知分类、残缺结构、无依据文案均重试两次，失败后没有后续触达', async (t) => {
  const f = await lab(t)
  const run = await activityD(f)
  let answer
  const gateway = await f.gateway((body, frame) => {
    const x = JSON.parse(body.messages[1].content)
    reply(frame, answer.text && x.config.categories ? { category: '高频' } : answer)
  })
  for (const [eventId, bad, reason] of [
    ['unknown', { category: '陌生' }, /类别不在/],
    ['missing', {}, /结构不完整/],
    ['wrong', { category: '低频' }, /笔数不符/],
    ['claim', { text: '已经到账二十元优惠券' }, /权益/],
    ['length', { text: '你'.repeat(71) }, /字数/],
  ]) {
    answer = bad
    const result = await run(eventId, gateway)
    assert.equal(result.status, 'FAILED')
    assert.equal(result.nodeId, bad.text ? 'copy' : 'classify')
    assert.match(result.reason, reason)
    const steps = result.steps.filter((s) => s.nodeId === result.nodeId)
    assert.deepEqual(
      steps.map((s) => s.status),
      ['RETRYING', 'RETRYING', 'FAILED'],
    )
    assert.deepEqual(
      steps.map((s) => s.input.modelCall.attempt),
      [1, 2, 3],
    )
    assert.equal(new Set(steps.map((s) => s.input.modelCall.id)).size, 3)
    assert.ok(steps.every((s) => !s.nextNode && !s.output && s.error))
    assert.equal(result.usage.calls, bad.text ? 4 : 3)
    assert.deepEqual(result.actions, [])
  }
  assert.equal((await f.db.query('SELECT * FROM demo_actions')).length, 0)
})
test('无网关时使用预置结果；文案校验使用 Unicode 字数和已发券事实', async (t) => {
  const f = await lab(t)
  const run = await activityD(f)
  const demo = await run('demo')
  assert.deepEqual(demo.usage, { calls: 0, inputTokens: 0, outputTokens: 0 })
  assert.equal(demo.steps.find((s) => s.nodeType === 'classify').output.outcome, '预置分类')
  assert.equal(demo.steps.find((s) => s.nodeType === 'copy').output.outcome, '预置文案')
  assert.deepEqual(await f.api('ai/calls'), [])
  const node = c.createNode('copy')
  const parse = (text, issued = false) =>
    database.checkNodeResponse(node, JSON.stringify({ text }), { issued })
  assert.throws(() => parse('恭喜您领取优惠券'))
  assert.throws(() => parse('恭喜领取５０元券', true))
  assert.ok(parse('您有一张优惠券待使用。', true))
  assert.ok(parse('🌟'.repeat(70)))
  assert.throws(() => parse('🌟'.repeat(71)))
  assert.deepEqual(
    [0, 1, 4, 5, 6].map((n) => database.frequency(['高频', '一般', '低频'], n)),
    ['低频', '一般', '一般', '高频', '高频'],
  )
})
test('临时库迁移可回退，重建后保留旧草稿', async (t) => {
  const { db, draft, api } = await lab(t)
  const before = await draft()
  const start = db.migrations.findIndex((m) => m.constructor.name === 'Copilot1797292807000')
  assert.ok(start >= 0)
  const count = db.migrations.length - start
  assert.ok(count >= 3)
  for (let i = 0; i < count; i++) await db.undoLastMigration()
  assert.equal(
    (await db.query("SELECT to_regclass('ai_calls') AS table_name"))[0].table_name,
    null,
  )
  assert.equal((await db.runMigrations()).length, count)
  assert.equal((await db.runMigrations()).length, 0)
  assert.deepEqual(await api('workflows/' + before.id), before)
})
