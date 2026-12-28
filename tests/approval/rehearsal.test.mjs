import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { lab, contracts } from '../copilot/fixture.mjs'

const brief = '会员单笔实付满 100 元送 20 元券。\n每人活动期间限领一次。'
const makeScene = (n, amount = 2000) => ({
  id: 'order-' + n,
  name: '订单 ' + n,
  origin: '手工',
  angles: ['金额'],
  purpose: '测试门槛',
  sample: {
    name: '模拟支付',
    initialState: {
      startAt: '2026-12-16T10:00:00+08:00',
      openingStock: 10,
      users: [{ userId: 'u', isMember: true }],
    },
    events: [
      {
        eventId: 'e',
        userId: 'u',
        orderId: 'o',
        type: 'order.paid',
        paidAmountFen: 10000 + n,
        occurredAt: '2026-12-16T10:00:00+08:00',
      },
    ],
    expected: [
      { eventId: 'e', userId: 'u', orderId: 'o', couponsFen: [amount], points: 0, sms: 0 },
    ],
  },
})

async function rehearse(api, flow, name, scenes = [makeScene(1)], options = {}) {
  const workflowId = flow.id
  const set = await api('rehearsals/sets', {
    workflowId,
    name,
    brief: options.brief ?? flow.brief,
    scenes,
    requestId: randomUUID(),
  })
  let run = await api('rehearsals/runs', {
    workflowId,
    setVersionId: set.id,
    definitionSnapshot: options.definition ?? flow.document.definition,
    sceneIds: options.selection ?? scenes.map((s) => s.id),
    requestId: randomUUID(),
    command: options.command,
  })
  while (!run.done && !options.pause)
    run = await api('rehearsals/runs/' + run.id + '/advance', { version: run.version })
  return run
}

async function submit(api, flow) {
  const { id } = await api('workflows/' + flow.id + '/submissions', { revision: flow.revision })
  return api('approvals/' + id, undefined, 'reviewb')
}

test('按送审原文及流程选取整组，排除局部、仅观察、未完成、调试与临时规则，冻结后不再改变', async (t) => {
  const { draft, api, http, browser } = await lab(t)
  const flow = await draft(contracts.template('reward'), brief)
  await rehearse(api, flow, '早期报告')
  const scenes = Array.from({ length: 6 }, (_, i) => makeScene(i, i < 2 ? 3000 : 2000))
  const full = await rehearse(api, flow, '门槛与重复领取', scenes, {
    brief: '  ' + brief.replace('\n', '\r\n') + '\t',
  })
  assert.equal(full.different, 2)
  assert.equal(full.completed, 6)
  await rehearse(api, flow, '仅复测两项', scenes, { selection: ['order-0', 'order-1'] })
  const observe = makeScene(0)
  delete observe.sample.expected
  await rehearse(api, flow, '仅观察', [observe])
  await rehearse(api, flow, '未完成', scenes, { pause: true })
  await rehearse(api, flow, '调试', undefined, { command: { mode: 'all' } })
  await rehearse(api, flow, '临时规则', undefined, { brief: brief.replace('100', '150') })
  const definition = contracts.template('reward').definition
  definition.nodes.find((n) => n.id === 'coupon').config.amountFen = 3000
  await rehearse(api, flow, '未保存的修改', undefined, { definition })
  await rehearse(api, await draft(contracts.template('reward'), brief), '其他活动')
  const layoutOnly = structuredClone(flow.document)
  layoutOnly.layout.coupon.x += 50
  const saved = await api(
    'workflows/' + flow.id + '/draft',
    { baseRevision: 1, title: '只改标题和布局', brief, document: layoutOnly },
    'operator',
    'PUT',
  )
  const frozen = await submit(api, saved)
  const summary = { name: '门槛与重复领取', scope: 'full', total: 6, failed: 2 }
  assert.deepEqual(frozen.report, summary)
  assert.equal((await http('rehearsals/runs/' + full.id, undefined, 'reviewb')).status, 403)
  assert.equal((await http('rehearsals/sets/' + full.set.id, undefined, 'reviewb')).status, 403)
  await rehearse(api, saved, '送审后再测')
  assert.deepEqual((await api('approvals/' + frozen.id, undefined, 'reviewb')).report, summary)
  const page = await browser(null, 'reviewb', 'approvals/review/' + frozen.id)
  await page.getByText('门槛与重复领取 · 整组 6 个场景，2 个不符', { exact: true }).waitFor()
})

test('仅改规则后可正常送审但旧结果不匹配，旧申请保留断言单位', async (t) => {
  const { draft, api, browser, db } = await lab(t)
  const flow = await draft(contracts.template('reward'), brief)
  await rehearse(api, flow, '初次预演')
  const [legacy] = await api('simulations/examples')
  await api('simulations', {
    ...legacy,
    workflowId: flow.id,
    definitionSnapshot: flow.document.definition,
    command: { mode: 'all' },
  })
  const next = await api(
    'workflows/' + flow.id + '/draft',
    { baseRevision: 1, title: flow.title, brief: brief.replace('100', '150') },
    'operator',
    'PUT',
  )
  const snapshot = await submit(api, next)
  assert.equal(snapshot.report, null)
  const page = await browser(null, 'reviewb', 'approvals/review/' + snapshot.id)
  await page.getByText('送审时没有匹配当前规则和流程的整组预演报告', { exact: true }).waitFor()

  const old = { name: '历史报告', total: 5, failed: 1 }
  const [{ id }] = await db.query(
    'INSERT INTO approvals(workflow_id,revision,submitter_id,report) SELECT id,1,owner_id,$2 FROM workflows WHERE id=$1 RETURNING id',
    [flow.id, old],
  )
  assert.deepEqual((await api('approvals/' + id, undefined, 'reviewb')).report, old)
  await page.goto(page.url().split('#')[0] + '#/approvals/review/' + id)
  await page.reload()
  await page.getByText('历史报告 · 5 笔断言，1 笔不符', { exact: true }).waitFor()
})

test('执行失败的整组不计入送审结果', async (t) => {
  const { draft, api } = await lab(t)
  const document = contracts.template('welcome')
  document.definition.nodes.find((n) => n.type === 'delay').config = {
    duration: 999999999,
    unit: 'days',
  }
  const flow = await draft(document, '新人支付转化')
  const [, sample] = await api('simulations/examples')
  const run = await rehearse(api, flow, '节点失败', [{ ...makeScene(1), sample }])
  assert.equal(run.failed, 1)
  assert.equal((await submit(api, flow)).report, null)
})

test('规则缺失或正文内部空白不同均不认作同一份依据，仍可送审', async (t) => {
  const { draft, api } = await lab(t)
  const empty = await draft()
  await rehearse(api, empty, '未填写规则')
  assert.equal((await submit(api, empty)).report, null)
  const flow = await draft(contracts.template('reward'), brief)
  await rehearse(api, flow, '规则内部空白变化', undefined, {
    brief: brief.replace('100 元', '100元'),
  })
  assert.equal((await submit(api, flow)).report, null)
})
