import assert from 'node:assert/strict'
import test from 'node:test'
import { lab, contracts as c } from './fixture.mjs'

const registration =
  '注册即发一张 20 元优惠券。72 小时后查询新订单，已支付则赠送 100 积分，否则发送一条优惠券提醒。'
const agreement = {
  summary: '注册、发券、延时和支付分支均与规则相符。',
  differences: [],
  questions: [],
  updates: [],
}

async function setup(t, document = c.template('welcome')) {
  const { api, draft, ask, gateway } = await lab(t)
  const saved = await draft(document)
  const session = await api('ai/sessions', { workflowId: saved.id })
  const requests = []
  let content
  await gateway((body, frame) => {
    requests.push(body)
    frame({ choices: [{ delta: { content }, finish_reason: 'stop' }] })
  })
  async function run(instruction, response, review = {}) {
    content = typeof response === 'string' ? response : JSON.stringify(response)
    const events = await ask(session, {
      instruction,
      document,
      source: 'model',
      review,
      revision: saved.revision,
    })
    return {
      result: events.at(-1),
      stages: events.filter((e) => e.type === 'tool').map((e) => e.text),
      text: events
        .filter((e) => e.type === 'text')
        .map((e) => e.text)
        .join(''),
    }
  }
  return { run, requests, api, saved }
}

test('注册转化的规则预审实际调用模型，保留原文、画布和调用阶段', async (t) => {
  const { run, requests, api, saved } = await setup(t)
  const { result, stages, text } = await run(registration, agreement)
  assert.equal(requests.length, 1)
  const context = JSON.parse(requests[0].messages.at(-1).content)
  assert.equal(context.rule, registration)
  assert.deepEqual(context.definition, saved.document.definition)
  assert.deepEqual(stages.slice(-2), ['等待模型预审', '校验预审结果'])
  assert.equal(result.call.promptVersion, 'review-v2')
  assert.equal(result.patch, undefined)
  assert.ok(text.includes(agreement.summary))
  assert.match(text, /仿真/)
  assert.equal((await api('ai/calls')).length, 1)
})

test('预审注册活动的面额差异只生成单项修复预览，不保存画布', async (t) => {
  const { run, saved, api } = await setup(t)
  const mismatch = '规则要求发放 100 元券，画布配置为 20 元。'
  const agreementNote = '支付后赠送 100 积分与原文一致。'
  const { result, text } = await run(registration.replace('20 元', '100 元'), {
    ...agreement,
    summary: '发券面额有差异。',
    differences: [mismatch, agreementNote],
    updates: [{ nodeId: 'coupon', field: 'amountFen', value: 10000, reason: mismatch }],
  })
  assert.ok(text.includes(mismatch))
  assert.ok(text.includes('核对 · ' + agreementNote))
  const expected = c.template('welcome')
  expected.definition.nodes.find((n) => n.type === 'coupon').config.amountFen = 10000
  assert.deepEqual(result.patch.after, expected)
  assert.equal(result.patch.changes.length, 1)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})

test('满额礼扩展为自定义活动后，预审核对整个流程，含糊的奖励不生成提案', async (t) => {
  const custom = c.template('reward')
  custom.definition.nodes.push(c.createNode('points'))
  custom.layout.points = { x: -136, y: 840 }
  custom.definition.edges.find((e) => e.source === 'coupon').target = 'points'
  custom.definition.edges.push({ source: 'points', sourcePort: 'next', target: 'issued' })
  const { run, requests } = await setup(t, custom)
  const question = '赠送积分的数量是多少？'
  const { result, text } = await run(c.rewardBrief + '达标用户还需赠送积分。', {
    ...agreement,
    summary: '积分规则有待明确。',
    questions: [question],
    updates: [{ nodeId: 'points', field: 'points', value: 200, reason: '假设赠送 200 积分' }],
  })
  assert.equal(requests.length, 1)
  assert.ok(text.includes(question))
  assert.equal(result.patch, undefined)
})

test('报告预审只传失败明细，核对注册积分并保留原仿真结果', async (t) => {
  const doc = c.template('welcome')
  doc.definition.nodes.find((n) => n.type === 'points').config.points = 50
  const { run, saved, api, requests } = await setup(t, doc)
  const sample = (await api('simulations/examples'))[1]
  const report = await api('simulations', {
    ...sample,
    workflowId: saved.id,
    definitionSnapshot: doc.definition,
    command: { mode: 'all' },
  })
  const { result } = await run(
    registration,
    {
      ...agreement,
      summary: '付款后赠送积分有差异。',
      differences: ['配置为 50 积分，规则要求 100 积分。'],
      updates: [
        { nodeId: 'points', field: 'points', value: 100, reason: '已支付则赠送 100 积分' },
      ],
    },
    { runId: report.id },
  )
  const context = JSON.parse(requests[0].messages.at(-1).content)
  const failed = report.assertions.filter((a) => a.differences.length)
  assert.equal(failed.length, 1)
  assert.deepEqual(context.failures, [
    { event: failed[0].eventId, details: failed[0].differences },
  ])
  assert.deepEqual(result.patch.after.definition, c.template('welcome').definition)
  assert.deepEqual((await api('simulations/' + report.id)).assertions, report.assertions)
})

test('模型预审建议不合法时不给出部分修改，响应格式错误时保留调用记录', async (t) => {
  const { run, api } = await setup(t)
  const invalid = await run(registration.replace('72', '48'), {
    ...agreement,
    summary: '等待时间不同。',
    differences: ['延时应为 48 小时。'],
    updates: [
      { nodeId: 'delay', field: 'duration', value: 48, reason: '等待 48 小时' },
      { nodeId: 'ghost', field: 'points', value: 500, reason: '原文未授权' },
    ],
  })
  assert.equal(invalid.result.patch, undefined)
  assert.match(invalid.text, /未生成/)
  assert.ok(invalid.result.call)
  const malformed = await run(registration, '{"summary":')
  assert.equal(malformed.result.type, 'error')
  assert.match(malformed.result.text, /预审.*格式/)
  assert.equal(malformed.result.call.status, 'completed')
  assert.equal((await api('ai/calls')).length, 2)
})

test('预审原文的金额留空时由模型澄清，不按标准金额生成修复', async (t) => {
  const { run } = await setup(t, c.template('reward'))
  const question = '请补充实付门槛。'
  const { result, text } = await run(c.rewardBrief.replace('100 元', '# 元'), {
    summary: '缺少金额',
    questions: [question],
    differences: [],
    updates: [],
  })
  assert.equal(result.type, 'done')
  assert.equal(result.call.promptVersion, 'review-v2')
  assert.ok(text.includes(question))
  assert.equal(result.patch, undefined)
})
