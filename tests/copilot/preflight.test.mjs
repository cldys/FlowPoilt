import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, contracts as c, database } from './fixture.mjs'
import { candidate, controlledOnline, rehearsalRequest } from '../preflight-fixture.mjs'

const gateway = { provider: 'deepseek', model: 'deepseek-flash' }
async function setup(t, modelGateway, document = c.template('welcome')) {
  const f = await lab(t, { modelGateway })
  const saved = await f.draft(document, '未授权外发的文字')
  const session = await f.api('ai/sessions', { workflowId: saved.id })
  const input = {
    source: 'preflight',
    instruction: '生成场景',
    document,
    revision: 1,
    rehearsal: rehearsalRequest(),
  }
  const path = 'ai/sessions/' + session.id + '/messages'
  return { ...f, saved, session, input, path }
}

test('拒绝无模型、本地模型和旧原文客户端，旧客户端不留消息，也不调用模型或发放权益', async (t) => {
  const { session, input, ask, http, api, db, path, gateway } = await setup(t)
  assert.equal(session.online, false)
  for (const rehearsal of [
    undefined,
    { mode: 'new', count: 1, focus: '', angles: ['参与资格'] },
  ]) {
    assert.equal(
      (await http(path, { ...input, instruction: '活动上线后，会员注册送券', rehearsal }))
        .status,
      400,
    )
  }
  assert.deepEqual(await db.query('SELECT id FROM ai_messages'), [])
  for (const local of [false, true]) {
    if (local) await gateway(() => assert.fail('本地模型不应收到预演请求'))
    const events = await ask(session, { ...input, rehearsal: rehearsalRequest() })
    assert.equal(events.at(-1).type, 'error')
    assert.match(events.at(-1).text, /在线 AI 未启用/)
  }
  assert.deepEqual(await api('ai/calls'), [])
  assert.deepEqual(await db.query('SELECT id FROM simulation_runs'), [])
  assert.deepEqual(await db.query('SELECT * FROM demo_actions'), [])
})

test('跨账号、审批人、过期、无效图和已删除活动不生成、不留消息', async (t) => {
  const prompts = controlledOnline(t, () => assert.fail('不应调用在线模型'))
  const { http, input, db, path, saved } = await setup(t, gateway)
  assert.equal((await http(path, input, 'other')).status, 404)
  assert.equal((await http(path, input, 'reviewb')).status, 403)
  assert.equal((await http(path, { ...input, revision: 3 })).status, 409)
  assert.equal((await http(path, { ...input, review: {} })).status, 400)
  assert.equal((await http(path, { ...input, document: c.emptyDocument() })).status, 400)
  await db.query('UPDATE workflows SET deleted_at=now() WHERE id=$1', [saved.id])
  assert.equal((await http(path, input)).status, 404)
  assert.equal(prompts.length, 0)
  assert.deepEqual(await db.query('SELECT id FROM ai_messages'), [])
})

test('自定义等待与积分配置送入在线模型，仅注册触发绑定预期，拒绝同刻辅助支付的预期', async (t) => {
  const doc = c.template('welcome')
  doc.definition.nodes.find((n) => n.type === 'delay').config.duration = 24
  doc.definition.nodes.find((n) => n.type === 'points').config.points = 98765
  doc.definition.nodes.find((n) => n.type === 'copy').config.prompt = '私有提示内容'
  doc.definition.nodes.find((n) => n.type === 'sms').config.message = '私有短信内容'
  const prompts = controlledOnline(t, (context) => {
    const s = candidate(context)
    s.check = 'timing'
    s.targetNodeId = context.nodes.find((n) => n.type === 'delay').id
    s.angles = ['支付时点']
    s.purpose = '检查等待是否提前'
    s.sample.name = '注册后 24 小时同刻支付'
    s.sample.events[0].occurredAt = '2026-12-17T08:00:00+08:00'
    s.sample.events.unshift({
      type: 'user.registered',
      userId: 'A',
      eventId: 'register',
      occurredAt: s.sample.initialState.startAt,
    })
    const auxiliary = s.sample.expected[0]
    s.sample.expected = [
      {
        eventId: 'register',
        userId: 'A',
        couponsFen: [2000],
        points: 98765,
        sms: 0,
        reason: context.nodes.find((n) => n.type === 'end').id,
      },
    ]
    const invalid = structuredClone(s)
    invalid.sample.expected.push(auxiliary)
    return context.count > 1 ? { scenes: [invalid, s] } : { scenes: [] }
  })
  const { saved, input, ask, session, api, db } = await setup(t, gateway, doc)
  const result = (await ask(session, { ...input, rehearsal: rehearsalRequest(2) })).at(-1)
  assert.equal(result.type, 'done', result.text)
  assert.equal(result.generation.invalid, 1)
  assert.equal(result.scenes.length, 1)
  assert.equal(result.scenes[0].sample.events.length, 2)
  assert.deepEqual(result.scenes[0].sample.expected, [
    {
      eventId: 'register',
      userId: 'A',
      couponsFen: [2000],
      points: 98765,
      sms: 0,
      reason: '已赠送积分',
      endNodeId: 'awarded',
    },
  ])
  assert.equal(result.patch, undefined)
  const body = prompts[0].messages.at(-1).content
  assert.match(body, /98765/)
  assert.match(body, /86401/)
  assert.doesNotMatch(body, /私有|未授权/)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
  assert.deepEqual(await db.query('SELECT id FROM executions'), [])
})

test('已保存场景追加检查版本与容量，禁止跨活动、旧版本和越界补充，拒绝付费调用', async (t) => {
  const prompts = controlledOnline(t, () => assert.fail('不应请求'))
  const { saved, input, path, http, session, ask, api, draft } = await setup(
    t,
    gateway,
    c.template('reward'),
  )
  const scene = { ...candidate(saved.document.definition, 12000), origin: '手动', name: '测试' }
  const save = (workflowId, count, baseId) =>
    api('rehearsals/sets', {
      workflowId,
      baseId,
      name: '用户场景',
      requestId: crypto.randomUUID(),
      brief: '',
      scenes: Array.from({ length: count }, (_, i) => ({ ...scene, id: 's' + i })),
    })
  const old = await save(saved.id, 2)
  const current = await save(saved.id, 50, old.id)
  const other = await save((await draft()).id, 1)
  const append = (setVersionId) => ({
    ...input,
    rehearsal: rehearsalRequest(1, { mode: 'append', setVersionId }),
  })
  for (const id of [old.id, other.id, crypto.randomUUID()])
    assert.equal((await http(path, append(id))).status, 409)
  const full = (await ask(session, append(current.id))).at(-1)
  assert.equal(full.type, 'error')
  assert.match(full.text, /50/)
  const missing = (
    await ask(session, {
      ...input,
      rehearsal: rehearsalRequest(1, {
        mode: 'replace',
        setVersionId: current.id,
        targetId: 'removed',
      }),
    })
  ).at(-1)
  assert.match(missing.text, /不存在/)
  assert.equal(prompts.length, 0)
})

test('在线预演能接收多笔用例拆成小帧的流，禁用提案工具并保留输出上限', async (t) => {
  const key = process.env.DEEPSEEK_API_KEY
  process.env.DEEPSEEK_API_KEY = 'fixture-only'
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = key
  })
  let body
  const content = JSON.stringify({
    rows: Array(5).fill(candidate({ nodes: [{ id: 'N2', type: 'condition' }] })),
  })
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
      promptVersion: 'preflight-v4',
      attempt: 1,
      json: true,
      log: async () => {},
    },
  )
  assert.equal(result.content, content)
  assert.equal(body.tools, undefined)
  assert.ok(body.max_tokens >= 4096 && body.max_tokens <= 8192)
})

for (const template of ['levels', 'bundle'])
  test(
    template + ' 依据实际等级、组合权益和用户关系规划，剔除仅换人名和时间的重复场景',
    async (t) => {
      const prompts = controlledOnline(t, (context) => {
        const scene = (level) => {
          const s = candidate(context)
          s.angles = [template === 'levels' ? '等级边界' : '动作顺序']
          s.sample.initialState.users[0].level = level
          s.sample.initialState.users[0].name = '用户' + level
          s.sample.events = [
            {
              type: 'manual',
              userId: 'A',
              eventId: 'm',
              occurredAt: s.sample.initialState.startAt,
            },
          ]
          if (template === 'bundle') {
            s.sample.events.push({
              ...s.sample.events[0],
              eventId: 'm2',
              occurredAt: '2026-12-' + (level === 2 ? 16 : 17) + 'T09:00:00+08:00',
            })
          }
          const amount = template === 'bundle' ? 2000 : [1000, 5000, 5000, 10000][level - 2]
          s.sample.expected = s.sample.events.map(({ eventId, userId }, i) => ({
            eventId,
            userId,
            couponsFen: i === 0 ? [amount] : [],
            points: template === 'bundle' && i === 0 ? 100 : 0,
            sms: template === 'bundle' && i === 0 ? 1 : 0,
            reason: context.nodes.filter((n) => n.type === 'end')[
              template === 'bundle' ? (i === 0 ? 1 : 0) : [3, 2, 2, 1][level - 2]
            ].id,
          }))
          return s
        }
        return { scenes: [2, 3, 4, 5, 5].slice(0, context.count).map(scene) }
      })
      const { input, ask, session } = await setup(t, gateway, c.template(template))
      const done = (await ask(session, { ...input, rehearsal: rehearsalRequest(5) })).at(-1)
      assert.equal(done.type, 'done', done.text)
      assert.equal(done.scenes.length, template === 'levels' ? 4 : 2)
      const plan = JSON.parse(prompts[0].messages.at(-1).content)
      if (template === 'levels') {
        assert.deepEqual(
          plan.boundaries.map((b) => b.values),
          [
            [5, 4, 6],
            [3, 2, 4],
          ],
        )
        assert.ok(!plan.angles.includes('动作顺序'))
        assert.ok(plan.angles.includes('参与资格'))
      } else {
        assert.ok(plan.angles.includes('动作顺序'))
        assert.ok(plan.angles.includes('库存不足'))
      }
    },
  )
