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
    brief: options.brief ?? '',
    sourceDefinition: options.legacy ? undefined : flow.document.definition,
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

test('按送审流程选取新版整组，排除局部、旧版、未完成和调试，修改说明和布局不影响匹配', async (t) => {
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
  await rehearse(api, flow, '旧版仅观察', [observe], { legacy: true })
  await rehearse(api, flow, '未完成', scenes, { pause: true })
  await rehearse(api, flow, '调试', undefined, { command: { mode: 'all' } })

  const definition = contracts.template('reward').definition
  definition.nodes.find((n) => n.id === 'coupon').config.amountFen = 3000
  await rehearse(api, flow, '未保存的修改', undefined, { definition })
  await rehearse(api, await draft(contracts.template('reward'), brief), '其他活动')
  const layoutOnly = structuredClone(flow.document)
  layoutOnly.layout.coupon.x += 50
  const saved = await api(
    'workflows/' + flow.id + '/draft',
    { baseRevision: 1, title: '只改标题、说明和布局', brief: '新说明', document: layoutOnly },
    'operator',
    'PUT',
  )
  const frozen = await submit(api, saved)
  const summary = {
    name: '门槛与重复领取',
    scope: 'full',
    total: 6,
    createdAt: full.createdAt,
    ...full.summary,
  }
  assert.deepEqual(frozen.report, summary)
  assert.equal((await http('rehearsals/runs/' + full.id, undefined, 'reviewb')).status, 403)
  assert.equal((await http('rehearsals/sets/' + full.set.id, undefined, 'reviewb')).status, 403)
  await rehearse(api, saved, '送审后再测')
  assert.deepEqual((await api('approvals/' + frozen.id, undefined, 'reviewb')).report, summary)
  const page = await browser(null, 'reviewb', 'approvals/review/' + frozen.id)
  await page
    .getByText(
      '门槛与重复领取 · 整组 6 个场景 · 通过 4 · 失败 2 · 潜在风险 0 · 未验证 0 · 待确认问题 0',
      { exact: true },
    )
    .waitFor()
})

test('只有旧轮报告时可正常送审但不匹配，旧申请保留断言单位', async (t) => {
  const { draft, api, browser, db } = await lab(t)
  const flow = await draft(contracts.template('reward'), brief)
  await rehearse(api, flow, '初次预演', undefined, { legacy: true })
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
  await page.getByText('送审时没有匹配当前流程的新版整组预演报告', { exact: true }).waitFor()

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

test('执行异常的最新整组保留在送审结果中', async (t) => {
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
  const report = (await submit(api, flow)).report
  assert.equal(report.errors, 1)
  assert.equal(report.failed, 1)
})

test('活动说明留空或空白变化不影响新版整组匹配', async (t) => {
  const { draft, api } = await lab(t)
  const empty = await draft()
  await rehearse(api, empty, '未填写规则')
  assert.equal((await submit(api, empty)).report.passed, 1)
  const flow = await draft(contracts.template('reward'), brief)
  await rehearse(api, flow, '规则内部空白变化', undefined, {
    brief: brief.replace('100 元', '100元'),
  })
  assert.equal((await submit(api, flow)).report.passed, 1)
})

test('冻结送审时的最新整组问题计数，后续决定不回写，审批人无法看到个人问题', async (t) => {
  const { draft, api } = await lab(t)
  const flow = await draft(contracts.template('reward'), '')
  await rehearse(api, flow, '较早全部通过')
  const q = makeScene(2)
  delete q.sample.expected
  const run = await rehearse(api, flow, '有风险', [makeScene(1), q])
  const sent = await submit(api, flow)
  assert.equal(sent.report.risk, 1)
  assert.equal(sent.report.questions, 1)
  assert.equal(sent.report.passed, 1)
  assert.deepEqual(
    Object.keys(sent.report).sort(),
    [
      'scope',
      'name',
      'createdAt',
      'total',
      'passed',
      'failed',
      'risk',
      'unverified',
      'questions',
      'technical',
      'errors',
      'pending',
    ].sort(),
  )
  const decided = await api('rehearsals/runs/' + run.id + '/reviews', {
    sceneId: q.id,
    requestId: randomUUID(),
    field: 'couponsFen',
    eventId: 'e',
    decision: 'accept',
    version: run.version,
  })
  assert.equal(decided.summary.risk, 0)
  assert.deepEqual(
    (await api('approvals/' + sent.id, undefined, 'reviewb')).report,
    sent.report,
  )
})
