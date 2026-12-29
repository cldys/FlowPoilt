import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { contracts, lab } from '../copilot/fixture.mjs'

const userId = 'private-user'
const day = '2026-12-16T10:00:00+08:00'
const payment = (n) => ({
  userId,
  eventId: 'private-event-' + n,
  orderId: 'private-order-' + n,
  occurredAt: day,
  type: 'order.paid',
  paidAmountFen: 10000 + n,
})
function example(name, amounts) {
  const events = amounts.map((_, i) => payment(i))
  return {
    id: 'private-' + amounts.length,
    name,
    origin: 'private-origin',
    angles: ['金额'],
    purpose: 'private-purpose',
    sample: {
      name: 'private-sample',
      initialState: {
        startAt: day,
        openingStock: 10,
        users: [{ userId, name: 'private-person', isMember: true }],
      },
      events,
      expected: events.map(({ userId, eventId, orderId }, i) => ({
        userId,
        eventId,
        orderId,
        couponsFen: [amounts[i]],
        points: 0,
        sms: 0,
      })),
    },
  }
}

async function run(api, flow, scenes) {
  const set = await api('rehearsals/sets', {
    workflowId: flow.id,
    name: '核对满额礼',
    brief: 'private-brief',
    scenes,
    sourceDefinition: flow.document.definition,
    requestId: randomUUID(),
  })
  return api('rehearsals/runs', {
    workflowId: flow.id,
    setVersionId: set.id,
    definitionSnapshot: flow.document.definition,
    sceneIds: scenes.map((s) => s.id),
    requestId: randomUUID(),
  })
}
async function submit(api, flow) {
  const row = await api('workflows/' + flow.id + '/submissions', { revision: flow.revision })
  return 'approvals/' + row.id
}

test('按送审申请冻结逐事件预期、实际和判定，不暴露样本、个人记录或其他申请', async (t) => {
  const { draft, api, http, actors } = await lab(t)
  const flow = await draft()
  const mixed = example('重复领取', [3000, 2000])
  const ai = example('金额边界', [3000])
  const field = { eventId: ai.sample.events[0].eventId, field: 'couponsFen' }
  Object.assign(ai, {
    expectationSource: 'ai',
    uncertainFields: [field],
    question: 'private-question',
    risk: field,
  })
  const rehearsal = await run(api, flow, [mixed, ai])
  const approve = await submit(api, flow)
  const path = approve + '/scenes'
  const read = () => api(path, undefined, 'reviewb')
  const data = await read()
  assert.deepEqual(contracts.approvalScenes.parse(data), data)
  assert.deepEqual(await api(path), data)
  assert.equal((await http(path, undefined, 'other')).status, 404)
  assert.equal(
    (await http('approvals/' + randomUUID() + '/scenes', undefined, 'reviewb')).status,
    404,
  )
  assert.doesNotMatch(
    JSON.stringify(data),
    /private-|requestId|sceneId|eventId|orderId|userId|baseline|criteria|variables|outputs/,
  )
  assert.ok(!JSON.stringify(data).includes(rehearsal.id))
  const [first, second] = data.scenes
  assert.equal(first.name, mixed.name)
  assert.equal(first.verdict, 'failed')
  assert.equal(first.events.length, 2)
  assert.ok(first.events[0].expected.includes('30 元券'))
  assert.ok(first.events[0].actual.includes('20 元券'))
  assert.ok(first.events[0].checks.some((c) => c.message === '券面额不符'))
  assert.ok(first.events[1].actual.includes('不发券'))
  assert.ok(first.events[1].checks.some((c) => c.message.includes('已领取')))
  assert.equal(second.verdict, 'risk')
  assert.ok(second.ai)
  assert.ok(second.events[0].checks.some((c) => c.status === 'risk'))
  assert.ok(!('scenes' in (await api(approve)).report))
  const decided = await api('rehearsals/runs/' + rehearsal.id + '/reviews', {
    ...field,
    sceneId: ai.id,
    requestId: randomUUID(),
    decision: 'accept',
    version: rehearsal.version,
  })
  assert.equal(decided.summary.risk, 0)
  const next = await api(
    'workflows/' + flow.id + '/draft',
    { baseRevision: 1, title: '二稿', brief: '', document: flow.document },
    'operator',
    'PUT',
  )
  const after = await submit(api, next)
  const confirmed = (await api(after + '/scenes')).scenes[1]
  assert.equal(confirmed.verdict, 'passed')
  assert.ok(confirmed.events[0].expected.includes('20 元券'))
  assert.ok(confirmed.events[0].checks.some((c) => c.message.includes('已确认')))
  await run(api, flow, [example('再次预演', [2000])])
  assert.deepEqual(await read(), data)
  await api('approvers/' + actors.reviewb.id + '/revoke', {}, 'admin')
  assert.equal((await http(path, undefined, 'reviewb')).status, 403)
})

test('未匹配和历史摘要都不拼接当前明细，观察与异常分别保留实际和错误', async (t) => {
  const { draft, api, db } = await lab(t)
  const flow = await draft()
  const path = (await submit(api, flow)) + '/scenes'
  const observed = example('仅观察', [1000])
  delete observed.sample.expected
  await run(api, flow, [observed])
  assert.deepEqual(await api(path), { scenes: null })
  const next = await api(
    'workflows/' + flow.id + '/draft',
    { baseRevision: 1, title: '二稿', brief: '', document: flow.document },
    'operator',
    'PUT',
  )
  const scene = (await api((await submit(api, next)) + '/scenes')).scenes[0]
  assert.deepEqual(scene.events[0].expected, [])
  assert.ok(scene.events[0].actual.includes('20 元券'))
  const legacy = await draft()
  const [{ id }] = await db.query(
    'INSERT INTO approvals(workflow_id,revision,submitter_id,report) SELECT id,1,owner_id,$2 FROM workflows WHERE id=$1 RETURNING id',
    [legacy.id, { name: '历史摘要', total: 2, failed: 0 }],
  )
  assert.deepEqual(await api('approvals/' + id + '/scenes'), { scenes: null })
  const doc = contracts.template('welcome')
  doc.definition.nodes.find((n) => n.type === 'delay').config = {
    duration: 999999999,
    unit: 'days',
  }
  const bad = await draft(doc)
  const [, sample] = await api('simulations/examples')
  await run(api, bad, [{ ...observed, sample }])
  const failed = (await api((await submit(api, bad)) + '/scenes')).scenes[0]
  assert.equal(failed.verdict, 'failed')
  assert.equal(failed.error, '等待时间超出范围')
  assert.doesNotMatch(JSON.stringify(failed), /duration|delay ·/)
})

test('人工纠正 AI 建议后，只展示送审时的有效预期和核对结论', async (t) => {
  const { draft, api } = await lab(t)
  const flow = await draft()
  const ai = example('会员达标', [2000])
  const field = { eventId: ai.sample.events[0].eventId, field: 'couponsFen' }
  Object.assign(ai, { expectationSource: 'ai', uncertainFields: [field] })
  const rehearsal = await run(api, flow, [ai])
  const reviewed = await api('rehearsals/runs/' + rehearsal.id + '/reviews', {
    ...field,
    sceneId: ai.id,
    version: rehearsal.version,
    requestId: randomUUID(),
    decision: 'reject',
    expected: [3000],
  })
  assert.equal(reviewed.summary.failed, 1)
  const snapshot = await submit(api, flow)
  const {
    scenes: [scene],
  } = await api(snapshot + '/scenes', undefined, 'reviewb')
  assert.equal(scene.verdict, 'failed')
  const [event] = scene.events
  assert.ok(event.expected.includes('30 元券'))
  assert.ok(event.actual.includes('20 元券'))
  assert.ok(
    event.checks.some((c) => c.status === 'failed' && c.message.includes('已确认不符合预期')),
  )
  assert.ok(event.checks.some((c) => c.message.includes('库存检查')))
  assert.doesNotMatch(JSON.stringify(event.checks), /与用例预期一致/)
})
