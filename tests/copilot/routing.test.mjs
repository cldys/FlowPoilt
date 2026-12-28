import assert from 'node:assert/strict'
import test from 'node:test'
import { lab, contracts as c, modelReplies } from './fixture.mjs'

test('拒绝旧来源及原文和报告预审，既不记录消息也不调用模型', async (t) => {
  const { draft, api, db, http } = await lab(t)
  const saved = await draft()
  const session = await api('ai/sessions', { workflowId: saved.id })
  const path = 'ai/sessions/' + session.id + '/messages'
  const input = { instruction: c.rewardBrief, revision: 1, document: saved.document }
  for (const body of [
    { source: 'model', review: {} },
    { source: 'model', review: { runId: saved.id } },
    { source: 'demo' },
    { source: 'cases' },
    { source: 'knowledge' },
    { source: 'demo', review: {} },
    { source: 'knowledge', review: {} },
    { source: 'preflight', review: {} },
  ]) {
    assert.equal((await http(path, { ...input, ...body })).status, 400)
  }
  assert.deepEqual(await db.query('SELECT id FROM ai_messages'), [])
  assert.deepEqual(await api('ai/calls'), [])
})

test('模型未配置时编排和流程审核提示配置，不回退或写入提案', async (t) => {
  const { draft, api, db, ask } = await lab(t)
  const saved = await draft()
  const session = await api('ai/sessions', { workflowId: saved.id })
  assert.equal(session.available, false)
  for (const source of ['model', 'audit']) {
    const result = (
      await ask(session, {
        instruction: source === 'audit' ? '检查流程' : c.rewardBrief,
        revision: 1,
        document: saved.document,
        source,
      })
    ).at(-1)
    assert.equal(result.type, 'error')
    assert.match(result.text, /模型未启用.*配置/)
    assert.doesNotMatch(result.text, /演示|切换/)
  }
  assert.deepEqual(await db.query('SELECT id FROM ai_messages WHERE proposal IS NOT NULL'), [])
  assert.deepEqual(await api('ai/calls'), [])
})

test('模型不能用废弃的满额礼命令生成模板提案', async (t) => {
  const { draft, api, gateway, ask } = await lab(t)
  const saved = await draft(c.emptyDocument())
  await modelReplies(gateway, { kind: 'reward', thresholdFen: 10000, couponFen: 2000 })
  const session = await api('ai/sessions', { workflowId: saved.id })
  const result = (
    await ask(session, {
      instruction: c.rewardBrief,
      revision: 1,
      document: saved.document,
      source: 'model',
    })
  ).at(-1)
  assert.equal(result.type, 'error')
  assert.equal(result.patch, undefined)
})

test('旧版演示或原文预审产生的提案即使有模型记录也不可继续应用', async (t) => {
  const { draft, api, db, http } = await lab(t)
  const saved = await draft()
  const session = await api('ai/sessions', { workflowId: saved.id })
  const patch = { before: saved.document, after: c.template('welcome'), revision: 1 }
  for (const source of ['demo', 'review']) {
    const [{ id }] = await db.query(
      `INSERT INTO ai_messages(session_id,revision,instruction,source,status,proposal)
       VALUES ($1,1,'旧提案',$2,'completed',$3) RETURNING id`,
      [session.id, source, patch],
    )
    await db.query(
      `INSERT INTO ai_calls(id,owner_id,message_id,attempt,model,prompt_version,status,elapsed_ms)
       SELECT gen_random_uuid(), owner_id, $1, 1, 'fixture', 'legacy', 'completed', 1
       FROM ai_sessions WHERE id=$2`,
      [id, session.id],
    )
    const res = await http('ai/proposals/' + id + '/decision', {
      decision: 'apply',
      document: saved.document,
      revision: 1,
    })
    assert.equal(res.status, 404)
  }
  assert.deepEqual(await db.query('SELECT id FROM ai_messages WHERE decision IS NOT NULL'), [])
})
