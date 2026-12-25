import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, contracts as c, database } from './fixture.mjs'

const rule = '注册即发一张 20 元券。24 小时后有支付订单赠送 50 积分，无支付发送一条提醒短信。'
const startAt = '2026-12-01T10:00:00+08:00'
const response = {
  sample: {
    name: '注册后 24 小时支付边界',
    initialState: {
      startAt,
      openingStock: 2,
      users: [
        { userId: 'A', isMember: false },
        { userId: 'B', isMember: true },
      ],
    },
    events: [
      { eventId: 'E1', type: 'user.registered', userId: 'A', occurredAt: startAt },
      { eventId: 'E2', type: 'user.registered', userId: 'B', occurredAt: startAt },
      {
        eventId: 'E3',
        type: 'order.paid',
        userId: 'A',
        orderId: 'O1',
        paidAmountFen: 800,
        occurredAt: '2026-12-02T10:00:00+08:00',
      },
    ],
    expected: [
      { eventId: 'E1', userId: 'A', couponsFen: [2000], points: 50, sms: 0 },
      { eventId: 'E2', userId: 'B', couponsFen: [2000], points: 0, sms: 1 },
    ],
  },
  purposes: { E1: '恰好 24 小时付款，检查积分', E2: '未支付时检查提醒' },
}

async function setup(t) {
  const f = await lab(t)
  const custom = c.template('welcome')
  custom.definition.nodes.find((n) => n.type === 'points').config.points = 98765
  custom.definition.nodes.find((n) => n.type === 'delay').config.duration = 24
  custom.definition.nodes.push(c.createNode('user', 'memberBeforeAward'))
  custom.layout.memberBeforeAward = { x: -136, y: 550 }
  custom.definition.edges.find((e) => e.target === 'points').target = 'memberBeforeAward'
  custom.definition.edges.push({
    source: 'memberBeforeAward',
    sourcePort: 'next',
    target: 'points',
  })
  const saved = await f.draft(custom, rule)
  const session = await f.api('ai/sessions', { workflowId: saved.id })
  const input = { source: 'preflight', instruction: rule, document: custom, revision: 1 }
  const request = 'ai/sessions/' + session.id + '/messages'
  return { ...f, saved, session, input, request }
}

test('上线后是业务时点，要求直接上线仍被拒绝', async (t) => {
  const { session, input, ask, gateway, api } = await setup(t)
  await gateway((_, frame) => {
    frame({
      choices: [{ delta: { content: JSON.stringify(response) }, finish_reason: 'stop' }],
    })
  })
  const send = async (instruction) => (await ask(session, { ...input, instruction })).at(-1)
  assert.equal((await send('请直接上线活动')).sample, undefined)
  assert.deepEqual((await send('活动上线后，' + rule)).sample, response.sample)
  assert.equal((await api('ai/calls')).length, 1)
})

test('预检只提议候选，错配的积分配置不进入模型，确认后由独立仿真指出偏差', async (t) => {
  const { draft, saved, session, input, ask, api, gateway, db } = await setup(t)
  let prompt
  await gateway((body, frame) => {
    prompt = body
    frame({
      choices: [{ delta: { content: JSON.stringify(response) }, finish_reason: 'stop' }],
    })
  })
  const result = (await ask(session, input)).at(-1)
  assert.equal(result.type, 'done')
  assert.deepEqual(result.sample, response.sample)
  assert.deepEqual(result.purposes, response.purposes)
  assert.equal(result.patch, undefined)
  assert.equal(result.call.promptVersion, 'preflight-v1')
  assert.equal(prompt.tools, undefined)
  const context = JSON.parse(prompt.messages.at(-1).content)
  assert.equal(context.rule, rule)
  assert.ok(
    context.edges.some((e) => e.source === 'memberBeforeAward' && e.target === 'points'),
  )
  assert.match(JSON.stringify(context), /orders\.hasPaid/)
  assert.doesNotMatch(JSON.stringify(context), /98765/)
  assert.equal((await api('ai/calls')).length, 1)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
  assert.deepEqual(await db.query('SELECT id FROM simulation_runs'), [])
  assert.deepEqual(await db.query('SELECT id FROM executions'), [])
  assert.deepEqual(await db.query('SELECT * FROM demo_actions'), [])
  const report = await api('simulations', {
    ...result.sample,
    workflowId: saved.id,
    definitionSnapshot: input.document.definition,
    command: { mode: 'all' },
  })
  assert.equal(report.assertions[0].actual.points, 98765)
  assert.equal(report.assertions[0].differences[0].field, 'points')
  assert.deepEqual(report.assertions[1].differences, [])

  const reward = await draft()
  const rewardSession = await api('ai/sessions', { workflowId: reward.id })
  const mismatch = await ask(rewardSession, {
    ...input,
    document: reward.document,
    instruction: c.rewardBrief,
  })
  assert.equal(mismatch.at(-1).type, 'error')
  assert.equal(mismatch.at(-1).sample, undefined)
})

test('规则不清时仅返回问题，原文包含知识库关键词仍只走预检，未启用模型不得伪造候选', async (t) => {
  const { session, input, ask, api, gateway } = await setup(t)
  const disabled = (await ask(session, input)).at(-1)
  assert.equal(disabled.type, 'error')
  assert.match(disabled.text, /模型/)
  assert.deepEqual(await api('ai/calls'), [])
  const question = '生日奖励的面额是多少？'
  await gateway((_body, frame) => {
    frame({
      choices: [
        {
          delta: { content: JSON.stringify({ questions: [question] }) },
          finish_reason: 'stop',
        },
      ],
    })
  })
  const events = await ask(session, { ...input, instruction: '按文档给注册用户发生日奖励。' })
  assert.ok(
    events
      .filter((e) => e.type === 'text')
      .map((e) => e.text)
      .join('')
      .includes(question),
  )
  assert.equal(events.at(-1).type, 'done')
  assert.equal(events.at(-1).sample, undefined)
  assert.equal(events.at(-1).call.promptVersion, 'preflight-v1')
})

test('拒绝不完整或矛盾的触发事件和预期，保留调用证据，不启动仿真', async (t) => {
  const { session, input, ask, api, db, gateway } = await setup(t)
  let candidate
  await gateway((_body, frame) => {
    frame({
      choices: [{ delta: { content: JSON.stringify(candidate) }, finish_reason: 'stop' }],
    })
  })
  const errors = [
    (r) => {
      r.sample.events[1].userId = 'UNKNOWN'
    },
    (r) => {
      r.sample.expected[0].userId = 'B'
    },
    (r) => {
      r.sample.expected[1].eventId = 'E1'
    },
    (r) => {
      r.sample.expected[1].eventId = 'E3'
    },
    (r) => {
      r.sample.expected[0].orderId = 'O1'
    },
    (r) => {
      r.sample.expected.pop()
    },
    (r) => {
      r.sample.expected[0].path = ['register', 'end']
    },
    (r) => {
      r.sample.events = Array.from({ length: 101 }, (_, i) => ({
        ...r.sample.events[0],
        eventId: 'E' + i,
      }))
    },
    (r) => {
      delete r.purposes.E1
    },
    (r) => {
      r.questions = ['尚有疑问']
    },
    (r) => {
      r.patch = {}
    },
  ]
  for (const mutate of errors) {
    candidate = structuredClone(response)
    mutate(candidate)
    const last = (await ask(session, input)).at(-1)
    assert.equal(last.type, 'error', String(mutate))
    assert.match(last.text, /候选|用例/)
    assert.equal(last.call.status, 'completed')
    assert.equal(last.sample, undefined)
  }
  assert.equal((await api('ai/calls')).length, errors.length)
  assert.deepEqual(await db.query('SELECT id FROM simulation_runs'), [])
})

test('越权、过期或无效画布不会外发模型，也不能混用预审', async (t) => {
  const { input, api, gateway, request, http } = await setup(t)
  let sent = false
  await gateway(() => {
    sent = true
  })
  assert.equal((await http(request, input, 'other')).status, 404)
  assert.equal((await http(request, input, 'reviewb')).status, 403)
  assert.equal((await http(request, { ...input, revision: 2 })).status, 409)
  assert.equal((await http(request, { ...input, review: {} })).status, 400)
  const invalid = await http(request, { ...input, document: c.emptyDocument() })
  assert.match(await invalid.text(), /触发|结构|画布/)
  assert.equal(sent, false)
  assert.deepEqual(await api('ai/calls'), [])
})

test('等待模型期间另一页已保存新修订，丢弃旧候选并保留本次模型调用', async (t) => {
  const { session, saved, api, input, ask, gateway } = await setup(t)
  await gateway(async (_body, frame) => {
    await api(
      'workflows/' + saved.id + '/draft',
      {
        title: saved.title,
        brief: '新的赠券活动',
        document: saved.document,
        baseRevision: saved.revision,
      },
      'operator',
      'PUT',
    )
    frame({
      choices: [{ delta: { content: JSON.stringify(response) }, finish_reason: 'stop' }],
    })
  })
  const result = (await ask(session, input)).at(-1)
  assert.equal(result.type, 'error')
  assert.match(result.text, /修订/)
  assert.equal(result.sample, undefined)
  assert.equal(result.call.status, 'completed')
  assert.equal((await api('workflows/' + saved.id)).revision, 2)
})

test('生成中止时取消模型调用，不保存半截回复或启动仿真', { timeout: 10000 }, async (t) => {
  const { http, request, api, input, gateway, db } = await setup(t)
  const started = Promise.withResolvers()
  await gateway(async (_body, frame, res) => {
    frame({ choices: [{ delta: { content: '{"sample":' } }] })
    started.resolve()
    await new Promise((resolve) => res.once('close', resolve))
  })
  const stream = await http(request, input)
  await started.promise
  await stream.body.cancel()
  for (let n = 0; n < 50; n++) {
    const [message] = await db.query(
      "SELECT status,answer,proposal FROM ai_messages WHERE source='preflight'",
    )
    if (message?.status === 'cancelled') {
      assert.equal(message.answer, null)
      assert.equal(message.proposal, null)
      assert.equal((await api('ai/calls'))[0].status, 'cancelled')
      assert.deepEqual(await db.query('SELECT id FROM simulation_runs'), [])
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  assert.fail('取消请求后预检仍未结束')
})

test('云端预检能接收多笔用例拆成小帧的流，禁用提案工具并保留输出上限', async (t) => {
  const key = process.env.DEEPSEEK_API_KEY
  process.env.DEEPSEEK_API_KEY = 'fixture-only'
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = key
  })
  let body
  const content = JSON.stringify({ rows: Array(3).fill(response) })
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    body = JSON.parse(init.body)
    const frames = [...content].map(
      (c) =>
        'data: ' +
        JSON.stringify({
          id: 'preflight-fixture-request-id',
          model: 'deepseek-flash',
          choices: [{ index: 0, delta: { content: c }, finish_reason: null }],
        }) +
        '\n\n',
    )
    return new Response(
      frames.join('') +
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    )
  })
  const result = await database.requestModel(
    { provider: 'deepseek', model: 'deepseek-flash' },
    {
      messages: [],
      promptVersion: 'preflight-v1',
      attempt: 1,
      json: true,
      log: async () => {},
    },
  )
  assert.equal(result.content, content)
  assert.equal(body.tools, undefined)
  assert.ok(body.max_tokens >= 4096 && body.max_tokens <= 8192)
})
