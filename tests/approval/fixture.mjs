import assert from 'node:assert/strict'
import { lab, database } from '../copilot/fixture.mjs'
export const start = '2026-12-16T10:00:00+08:00'
export async function releaseLab(t) {
  const f = await lab(t, { clock: start })
  const { api, db } = f
  await db.query(
    'INSERT INTO demo_customers(owner_id,user_id,name,is_member,level) SELECT $1,code,name,member,level FROM demo_profiles',
    [f.actors.operator.id],
  )
  const clock = async (instant) => {
    await db.query('UPDATE lab_clock SET instant=$1', [instant])
    assert.equal((await db.query('SELECT now() AS ts'))[0].ts.getTime(), Date.parse(instant))
  }
  async function approve(flow) {
    const a = await api('workflows/' + flow.id + '/submissions', { revision: flow.revision })
    const decision = await api(
      'approvals/' + a.id + '/decision',
      { decision: 'APPROVED' },
      'reviewb',
    )
    assert.equal(decision.revision, flow.revision)
    return { revision: a.revision, approvalId: a.id }
  }
  const publish = async (flow) => api('workflows/' + flow.id + '/releases', await approve(flow))
  const update = (flow, document, title = flow.title) =>
    api(
      'workflows/' + flow.id + '/draft',
      { baseRevision: flow.revision, title, brief: flow.brief, document },
      'operator',
      'PUT',
    )
  async function drive(id) {
    for (let i = 0; i <= 100; i++) {
      const run = await api('executions/' + id)
      if (run.status !== 'READY') return run
      assert.ok(await database.advanceExecution(db, id, run.version))
    }
    assert.fail('超过节点上限')
  }
  const trigger = async (flow, event) =>
    drive((await api('published-events', { workflowId: flow.id, ...event })).id)
  return { ...f, approve, publish, clock, drive, update, trigger }
}
export const order = (id, userId = 'U03') => ({
  type: 'order.paid',
  orderId: id,
  eventId: 'E-' + id,
  userId,
  paidAmountFen: 10000,
})
