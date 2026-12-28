import assert from 'node:assert/strict'
import test from 'node:test'
import { lab, contracts as c } from './fixture.mjs'

test('越权、过期、缺失连线或混用任意指令的审核请求不能外发', async (t) => {
  const { draft, api, db, gateway, http } = await lab(t)
  const saved = await draft()
  const session = await api('ai/sessions', { workflowId: saved.id })
  const path = 'ai/sessions/' + session.id + '/messages'
  const input = {
    source: 'audit',
    instruction: '检查流程',
    revision: 1,
    document: saved.document,
  }
  let sent = false
  await gateway(() => {
    sent = true
  })
  assert.equal((await http(path, input, 'other')).status, 404)
  assert.equal((await http(path, input, 'reviewb')).status, 403)
  assert.equal((await http(path, { ...input, revision: 2 })).status, 409)
  const broken = c.template('reward')
  broken.definition.edges.pop()
  for (const body of [
    { instruction: c.rewardBrief },
    { document: c.emptyDocument() },
    { document: broken },
    { review: {} },
  ])
    assert.equal((await http(path, { ...input, ...body })).status, 400)
  assert.equal(sent, false)
  assert.deepEqual(await db.query('SELECT id FROM ai_messages'), [])
  assert.deepEqual(await api('ai/calls'), [])
})

test('审核评测区分正确分支、发券结果判断反转和残缺回复', async (t) => {
  const { gateway } = await lab(t)
  const { scoreReview } = await import('./score.mjs')
  const risk = {
    level: 'risk',
    nodeId: 'issued',
    title: '发券判断反转',
    impact: '发券失败仍赠送积分并发送短信。',
    advice: '在已发券为真时再赠送积分。',
  }
  const replies = [[], [risk], [risk], null]
  const server = await gateway((_, frame) => {
    const findings = replies.shift()
    const content = findings ? JSON.stringify({ findings }) : '{'
    frame({ choices: [{ delta: { content }, finish_reason: 'stop' }] })
  })
  const result = await scoreReview(server)
  assert.equal(result.parseRate, 0.75)
  assert.equal(result.accuracy, 0.5)
  assert.equal(result.falsePositives, 1)
  assert.equal(result.falseNegatives, 1)
  assert.ok(result.cases.every((item) => item.call.promptVersion === 'flow-audit-v1'))
})
