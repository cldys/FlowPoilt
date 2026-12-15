import assert from 'node:assert/strict'
import { database, contracts as c } from './fixture.mjs'

// Fixed activity D. Six paid orders within 90 days, an older order outside the window.
export async function activityD(fixture) {
  const { draft, api, db } = fixture
  const flow = await draft(c.template('recall'))
  const userId = 'U06'
  await api(
    'demo/customers',
    {
      userId,
      name: '测试会员',
      isMember: true,
      level: 3,
      lastLogin: new Date(Date.now() - 31 * 86400000).toISOString(),
    },
    'operator',
    'PUT',
  )
  for (let i = 1; i <= 7; i++)
    await api('demo/orders', { orderId: 'P' + i, userId, paidAmountFen: 1000 })
  await db.query("UPDATE demo_orders SET paid_at=now()-interval '91 days' WHERE order_id='P7'")
  return async function run(eventId, gateway) {
    const { id } = await api('executions', {
      workflowId: flow.id,
      revision: 1,
      userId,
      eventId,
      type: 'manual',
    })
    for (let version = 0; version < 15; version++) {
      const result = await database.advanceExecution(db, id, version, gateway)
      assert.equal(result, true)
      const detail = c.executionDetail.parse(await api('executions/' + id))
      if (!['READY', 'RETRYING'].includes(detail.status)) {
        assert.equal(await database.advanceExecution(db, id, version, gateway), false)
        return detail
      }
      // Only fast-forward the isolated retry clock. Never wake the 7-day wait here.
      if (detail.status === 'RETRYING')
        await db.query('UPDATE executions SET available_at=now() WHERE id=$1', [id])
    }
    throw Error('未在预期步数内结束')
  }
}
export async function evaluate(fixture, gateway) {
  const run = await activityD(fixture)
  const results = []
  for (let i = 1; i <= 3; i++) {
    const detail = await run('E' + i, gateway)
    const attempts = detail.steps.filter((s) => s.input.modelCall)
    const calls = await fixture.api('ai/calls')
    for (const step of attempts) {
      const audit = calls.find((row) => row.id === step.input.modelCall.id)
      assert.equal(audit.executionId, detail.id)
      assert.equal(audit.nodeId, step.nodeId)
      assert.equal(audit.attempt, step.attempt)
      assert.equal(audit.inputTokens, step.input.modelCall.inputTokens?.toString() ?? null)
      assert.equal(audit.outputTokens, step.input.modelCall.outputTokens?.toString() ?? null)
    }
    const category = detail.steps.find((s) => s.nodeType === 'classify' && s.output)?.output
      .category
    const text = detail.actions[0]?.message
    results.push({
      round: i,
      category,
      text,
      attempts: attempts.map((s) => ({ ...s.input.modelCall, error: s.error })),
      pass:
        category === '高频' &&
        detail.status === 'WAITING' &&
        detail.actions.length === 1 &&
        detail.actions[0]?.kind === 'sms' &&
        !!text &&
        Array.from(text).length <= 70 &&
        !/券/.test(text) &&
        attempts.length === 2,
    })
  }
  return results
}
