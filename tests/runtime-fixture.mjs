import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import contracts from '../packages/contracts/dist/index.js'
import database from '../packages/database/dist/index.js'

export async function fixture({ login, request, db }) {
  const token = await login('operator-a')
  const api = async (path, body, method) => {
    const r = await request(path, token, body, method)
    const data = await r.json()
    assert(r.ok, path + ' ' + r.status + ' ' + JSON.stringify(data))
    return data
  }
  const draft = (document = contracts.template('reward')) =>
    api('/workflows', { title: '运行隔离测试', brief: '', document })
  const start = (flow, values = {}) => {
    const key = randomUUID()
    const body = {
      workflowId: flow.id,
      revision: flow.revision,
      userId: 'U03',
      eventId: key,
      ...values,
    }
    if (body.type === 'manual') return api('/executions', body)
    if (body.type === 'user.registered') return api('/events', body)
    return api('/events', { type: 'order.paid', orderId: key, paidAmountFen: 10000, ...body })
  }
  const run = async (id) => (await db.query('SELECT * FROM executions WHERE id=$1', [id]))[0]
  const drain = async ({ id }) => {
    for (let v = 0; v <= 100; v++)
      if (!(await database.advanceExecution(db, id, v))) return run(id)
    assert.fail('超过节点上限')
  }
  const until = async (id, status, timeout = 10000) => {
    const end = Date.now() + timeout
    let r
    do {
      r = await run(id)
      if (r.status === status) return r
      await pause(50)
    } while (Date.now() < end)
    assert.fail(
      '未到达 ' + status + '，最后状态 ' + r.status + ' ' + r.node_id + ' ' + r.reason,
    )
  }
  return { api, draft, start, token, run, drain, until }
}

export async function consumers({ db, cfg }, count = 1) {
  const { runtimeQueue } = await import('../apps/worker/dist/runtime.js')
  const errors = []
  const workers = Array.from({ length: count }, () =>
    runtimeQueue(db, cfg, (e) => errors.push(e)),
  )
  await Promise.all(workers.map((w) => w.ready()))
  return async () => {
    await Promise.all(workers.map((w) => w.close()))
    assert.deepEqual(errors, [])
  }
}
