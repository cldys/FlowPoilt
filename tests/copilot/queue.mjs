import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import assert from 'node:assert/strict'
import { runtimeQueue } from '../../apps/worker/dist/runtime.js'
import { lab } from './fixture.mjs'
import { activityD } from './nodes.mjs'

test('A08 · 队列真实投递、指数退避和无效结果隔离', { timeout: 25000 }, async (t) => {
  const port = Number(process.env.FLOWPILOT_LAB_REDIS_PORT)
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, '请指定隔离 Redis 端口')
  const f = await lab(t)
  await activityD(f)
  const [flow] = await f.api('workflows')
  const times = []
  const gateway = await f.gateway((body, frame) => {
    times.push(Date.now())
    frame({
      choices: [{ delta: { content: '{"category":"无效类别"}' }, finish_reason: 'stop' }],
    })
  })
  process.env.FLOWPILOT_AI_PROVIDER = 'local'
  process.env.FLOWPILOT_MODEL_PORT = String(gateway.port)
  process.env.FLOWPILOT_MODEL_NAME = gateway.model
  const errors = []
  const queue = runtimeQueue(
    f.db,
    { DB_NAME: f.db.options.database, REDIS_HOST: '127.0.0.1', REDIS_PORT: port },
    (e) => errors.push(e.name),
  )
  try {
    await queue.ready()
    const { id } = await f.api('executions', {
      workflowId: flow.id,
      revision: 1,
      userId: 'U06',
      eventId: 'queue',
      type: 'manual',
    })
    for (let i = 0; i < 120; i++) {
      const record = await f.api('executions/' + id)
      if (record.status === 'FAILED') {
        assert.equal(record.nodeId, 'classify')
        assert.equal(times.length, 3)
        assert.ok(times[1] - times[0] >= 900)
        assert.ok(times[2] - times[1] >= 1900)
        assert.equal(record.actions.length, 0)
        assert.deepEqual(errors, [])
        return
      }
      await delay(120)
    }
    assert.fail('队列未在预期时间内完成')
  } finally {
    await queue.close()
  }
})
