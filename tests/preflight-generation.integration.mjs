import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import test from 'node:test'
import c from '../packages/contracts/dist/index.js'
import { withHttp } from './http-fixture.mjs'
import { fixture } from './runtime-fixture.mjs'
import { candidate, controlledOnline, rehearsalRequest } from './preflight-fixture.mjs'

test('AI 用例按触发事件绑定预期和可选风险，旧记录兼容', () => {
  const sample = candidate(c.template('reward').definition)
  const old = { ...sample, id: 'trial', origin: 'AI', name: sample.sample.name }
  delete old.risk
  delete old.sample.expected
  assert.ok(c.rehearsalScene.safeParse(old).success)
  const ai = {
    ...old,
    expectationSource: 'ai',
    risk: { eventId: 'E1', field: 'couponsFen' },
    sample: {
      ...old.sample,
      expected: [
        { eventId: 'E1', userId: 'A', orderId: 'O1', couponsFen: [2000], points: 0, sms: 0 },
      ],
    },
  }
  assert.ok(c.rehearsalScene.safeParse(ai).success)
  for (const patch of [
    { sample: old.sample },
    { uncertainFields: [{ eventId: 'E9', field: 'couponsFen' }] },
    { uncertainFields: [ai.risk, ai.risk] },
    { expectationSource: undefined, question: undefined, risk: undefined, uncertainFields: [] },
    { expectationSource: undefined },
    { editedFields: [ai.risk] },
    { editedFields: [{ ...ai.risk, eventId: 'missing' }] },
    { risk: { ...ai.risk, eventId: 'missing' } },
    { question: undefined },
    { risk: undefined },
  ])
    assert.equal(c.rehearsalScene.safeParse({ ...ai, ...patch }).success, false)
  assert.ok(c.rehearsalScene.safeParse({ ...ai, risk: undefined, question: undefined }).success)
})

async function usingModel(t, reply, run, source = 'reward') {
  const prompts = controlledOnline(t, reply)
  await withHttp(t, async (ctx) => {
    const { api, token } = await fixture(ctx)
    const document = c.template(source)
    const saved = await api('/workflows', { title: '私有标题', brief: '', document })
    const session = await api('/ai/sessions', { workflowId: saved.id })
    const url = '/ai/sessions/' + session.id + '/messages'
    const input = {
      source: 'preflight',
      instruction: '生成场景',
      revision: saved.revision,
      document,
      rehearsal: rehearsalRequest(),
    }
    const send = async (changes = {}) => {
      const res = await ctx.request(url, token, { ...input, ...changes })
      const txt = await res.text()
      assert.equal(res.status, 200, txt)
      return txt
        .trim()
        .split('\n\n')
        .map((e) => JSON.parse(e.slice(6)))
    }
    await run({ ...ctx, api, token, session, saved, url, input, send, prompts })
    assert.deepEqual(await ctx.db.query('SELECT id FROM simulation_runs'), [])
    assert.deepEqual(await ctx.db.query('SELECT * FROM demo_actions'), [])
  })
}

test('描述可选，默认生成 10 个，空白不外发，非法描述在调用前被拒绝', async (t) => {
  await usingModel(
    t,
    (context) => ({ scenes: [candidate(context)] }),
    async ({ input, request, token, url, prompts, send }) => {
      const rehearsal = rehearsalRequest()
      delete rehearsal.count
      for (const scenarioDescription of ['文'.repeat(301), 'A\0B', ' 券 ', 23]) {
        const res = await request(url, token, {
          ...input,
          rehearsal: { ...rehearsal, scenarioDescription },
        })
        assert.equal(res.status, 400)
        assert.match(await res.text(), /场景描述请留空或输入 2 至 300 字/)
      }
      assert.equal(prompts.length, 0)
      const done = (
        await send({ rehearsal: { ...rehearsal, scenarioDescription: ' \n\t ' } })
      ).at(-1)
      assert.equal(done.generation.requested, 10)
      assert.equal(prompts.length, 3)
      for (const p of prompts)
        assert.doesNotMatch(JSON.stringify(p), /scenarioDescription|focusQuote|focusCount/)
      assert.deepEqual((await send({ rehearsal })).at(-1).scenes, done.scenes)
      assert.equal(prompts.length, 3)
    },
  )
})

test('指定场景与自动目标混合，原话不写对话，去重和预期沿用流程规则', async (t) => {
  const scenarioDescription = '库存为零，请测试符合条件时能不能领券。'
  await usingModel(
    t,
    (context) => {
      const scenes = [9998, 9999, 10000, 10001, 10002].map((amount) =>
        candidate(context, amount),
      )
      if (context.batch === 1) {
        for (const [index, s] of scenes.entries()) {
          s.sample.initialState.openingStock = 0
          if (index >= 2) {
            s.focusQuote = '库存为零'
            s.purpose = '检查库存为零且金额达标的情况'
          }
        }
      }
      return { scenes }
    },
    async ({ send, input, db, token, request, url, prompts }) => {
      input.rehearsal = rehearsalRequest(10, {
        scenarioDescription: ' ' + scenarioDescription + ' ',
      })
      const done = (await send()).at(-1)
      assert.equal(done.type, 'done', done.text)
      assert.equal(done.scenes.length, 10)
      const focused = done.scenes.filter((s) => s.origin.startsWith('AI · 指定场景 · '))
      assert.equal(focused.length, 3)
      for (const scene of focused) {
        assert.equal(scene.sample.initialState.openingStock, 0)
        assert.deepEqual(scene.sample.expected[0].couponsFen, [])
        assert.equal(scene.expectationSource, 'ai')
        assert.equal('focusQuote' in scene, false)
      }
      assert.equal(prompts.length, 2)
      const [first, second] = prompts.map((p) => JSON.parse(p.messages.at(-1).content))
      assert.equal(first.scenarioDescription, scenarioDescription)
      assert.equal(first.focusCount, 3)
      assert.equal(first.goals.length, 2)
      assert.equal(second.goals.length, 5)
      assert.ok(!('scenarioDescription' in second))
      assert.equal(prompts[0].max_tokens, 8192)
      assert.ok(!prompts[0].messages[0].content.includes(scenarioDescription))
      assert.ok(
        !JSON.stringify(await db.query('SELECT * FROM ai_messages')).includes(
          scenarioDescription,
        ),
      )
      assert.deepEqual((await send()).at(-1).scenes, done.scenes)
      const stale = await request(url, token, {
        ...input,
        rehearsal: { ...input.rehearsal, scenarioDescription: '另一种情况' },
      })
      assert.equal(stale.status, 409)
      assert.equal(prompts.length, 2)
    },
  )
})

test('指定场景被忽略或无效时不把普通用例当作成功结果，补缺仍无效则提示修改', async (t) => {
  await usingModel(
    t,
    (ctx) => {
      const wrong = candidate(ctx)
      wrong.focusQuote = ctx.batch === 1 ? '未提及的内容' : '跨日复购'
      if (ctx.batch === 2) wrong.sample.expected = []
      return { scenes: [wrong, candidate(ctx, 9999)] }
    },
    async ({ send, prompts, db }) => {
      const events = await send({
        rehearsal: rehearsalRequest(10, { scenarioDescription: '跨日复购' }),
      })
      assert.equal(prompts.length, 3)
      assert.equal(events.at(-1).type, 'error')
      assert.match(events.at(-1).text, /未生成符合描述/)
      assert.equal(
        events.some((e) => e.scenes?.length),
        false,
      )
      assert.deepEqual(await db.query('SELECT id FROM rehearsal_sets'), [])
    },
  )
})

function midnightOrders(context, secondAmount = 10000) {
  const repeat = candidate(context)
  repeat.focusQuote = '同一会员'
  repeat.purpose = '核对同一人连续两天的限领'
  repeat.sample.events[0].occurredAt = '2026-12-16T23:59:30+08:00'
  const ids = { eventId: 'E2', orderId: 'O2' }
  repeat.sample.events.push({
    ...repeat.sample.events[0],
    ...ids,
    paidAmountFen: secondAmount,
    occurredAt: '2026-12-16T16:00:30Z',
  })
  repeat.sample.expected.push({ ...repeat.sample.expected[0], ...ids })
  return repeat
}

test('短摘录和照抄描述均不能绕过完整场景的身份、库存、次数、跨日与金额条件', async (t) => {
  const midnight = '同一会员在午夜前后各支付一笔达标订单'
  const cases = [
    [midnight, midnight],
    ['同一会员跨日支付两次', '同一会员'],
    ['库存为零', '库存'],
    ['同一会员支付两次', '同一会员'],
  ]
  await usingModel(
    t,
    (ctx) => {
      if (!ctx.scenarioDescription) return { scenes: [candidate(ctx)] }
      const single = candidate(ctx, 9000)
      single.purpose = ctx.scenarioDescription
      single.focusQuote = cases.find(([desc]) => desc === single.purpose)[1]
      if (single.purpose !== midnight) return { scenes: [single] }
      const other = midnightOrders(ctx)
      other.sample.initialState.users.push({ userId: 'B', isMember: true })
      other.sample.events[1].userId = other.sample.expected[1].userId = 'B'
      const guest = midnightOrders(ctx)
      guest.sample.initialState.users[0].isMember = false
      const sameDay = midnightOrders(ctx)
      sameDay.sample.events[1].occurredAt = '2026-12-16T15:59:59Z'
      return { scenes: [single, other, guest, sameDay, midnightOrders(ctx, 9999)] }
    },
    async ({ send }) => {
      for (const [scenarioDescription] of cases) {
        const events = await send({ rehearsal: rehearsalRequest(10, { scenarioDescription }) })
        assert.equal(events.at(-1).type, 'error', scenarioDescription)
        assert.match(events.at(-1).text, /未生成符合描述/)
        assert.ok(!events.some((e) => e.scenes?.length))
      }
    },
  )
})

test('跨日复购核对实际订单，允许目的用不同措辞，多个场景可分别覆盖', async (t) => {
  const scenarioDescription = '库存为零；同一会员在午夜前后各支付一笔达标订单'
  await usingModel(
    t,
    (context) => {
      if (!context.scenarioDescription) return { scenes: [candidate(context, 9999)] }
      return { scenes: [midnightOrders(context), candidate(context, 9999)] }
    },
    async ({ send }) => {
      const done = (
        await send({ rehearsal: rehearsalRequest(10, { scenarioDescription }) })
      ).at(-1)
      assert.equal(done.type, 'done', done.text)
      const requested = done.scenes.filter((s) => s.origin.startsWith('AI · 指定场景 · '))
      assert.equal(requested.length, 1)
      assert.equal(requested[0].sample.events.length, 2)
      assert.equal(requested[0].sample.expected[1].reason, '已领取')
    },
  )
})

test('未达标订单不应被当作达标订单过滤', async (t) => {
  const scenarioDescription = '会员支付一笔未达标订单'
  await usingModel(
    t,
    (context) => ({
      scenes: [
        { ...candidate(context, 9999), focusQuote: '未达标订单', purpose: scenarioDescription },
      ],
    }),
    async ({ send }) => {
      const done = (await send({ rehearsal: rehearsalRequest(1, { scenarioDescription }) })).at(
        -1,
      )
      assert.equal(done.type, 'done', done.text)
      assert.deepEqual(done.scenes[0].sample.expected[0].couponsFen, [])
    },
  )
})

test('补缺同样可生成指定用例，最后一个名额留给有效的指定场景', async (t) => {
  await usingModel(
    t,
    (ctx) => {
      if (ctx.batch === 1) return { scenes: [candidate(ctx, 9999), candidate(ctx, 9998)] }
      const s = candidate(ctx, 10001)
      s.purpose = '检查确认库存为零'
      s.focusQuote = '库存为零'
      s.sample.initialState.openingStock = 0
      return { scenes: [s] }
    },
    async ({ send, prompts }) => {
      const events = await send({
        rehearsal: rehearsalRequest(2, { scenarioDescription: '库存为零' }),
      })
      assert.equal(events.at(-1).type, 'done')
      assert.equal(prompts.length, 2)
      assert.equal(JSON.parse(prompts[1].messages.at(-1).content).focusCount, 1)
      assert.equal(events.at(-1).scenes.length, 2)
      assert.equal(events.at(-1).scenes.filter((s) => s.origin.includes('指定场景')).length, 1)
    },
  )
})

test('支付用例允许模型用结束节点代号说明拒绝分支，核对金额边界且不泄露文案', async (t) => {
  await usingModel(
    t,
    (context) => {
      const scene = candidate(context, 9999)
      const no = context.edges.find(
        (e) => e.source === scene.targetNodeId && e.sourcePort === 'no',
      )
      scene.sample.expected[0].reason = no.target
      return { scenes: [scene] }
    },
    async ({ send, prompts }) => {
      const reply = (await send()).at(-1)
      assert.equal(reply.type, 'done', reply.text)
      assert.equal(reply.scenes[0].sample.expected[0].reason, '未达标')
      assert.equal(reply.scenes[0].sample.expected[0].endNodeId, 'excluded')
      assert.doesNotMatch(JSON.stringify(prompts), /未达标/)
      assert.match(prompts[0].messages[0].content, /gt.*严格大于/)
    },
  )
})

test('无原文，自定义未保存配置、金额上下差一分、脱敏、目标和重试不重复调用', async (t) => {
  await usingModel(
    t,
    (context) => ({ scenes: [14999, 15000, 15001].map((f) => candidate(context, f)) }),
    async ({ api, token, request, url, session, prompts, input, send, saved, db }) => {
      assert.equal(session.online, true)
      const { nodes } = input.document.definition
      nodes.find((n) => n.type === 'condition').config.when.rules[1] = {
        field: 'paid.paidAmountFen',
        operator: 'gt',
        value: 15000,
      }
      nodes.find((n) => n.type === 'coupon').config.template = '私有模板'
      nodes.find((n) => n.type === 'end').config.reason = '私有文案'
      input.rehearsal = rehearsalRequest(3, {
        priorityNodeIds: ['condition'],
        priorityAngles: ['金额边界', '私有指令'],
      })
      const events = await send()
      const done = events.at(-1)
      assert.equal(done.type, 'done', done.text)
      assert.equal(done.generation.requested, 3)
      assert.equal(done.generation.batches, 1)
      assert.equal(done.call.promptVersion, 'preflight-v5')
      assert.equal(done.call.outputTokens, 222)
      assert.deepEqual(
        done.scenes.map((s) => s.sample.events[0].paidAmountFen),
        [14999, 15000, 15001],
      )
      assert.ok(
        done.scenes.every(
          (s) =>
            s.targetNodeId === 'condition' &&
            s.check === 'business' &&
            s.expectationSource === 'ai',
        ),
      )
      assert.deepEqual(
        done.scenes.map((s) => s.sample.expected[0].couponsFen),
        [[], [], [2000]],
      )
      assert.deepEqual(
        done.scenes.map((s) => s.risk?.eventId),
        [undefined, 'E1', undefined],
      )
      assert.ok(events.some((e) => e.type === 'tool' && e.scenes?.length === 3))
      const body = prompts[0],
        msg = JSON.parse(body.messages.at(-1).content)
      assert.equal(body.max_tokens, 8192)
      assert.equal(body.tools, undefined)
      assert.doesNotMatch(
        JSON.stringify(msg),
        /私有|prompt|布局|原文|layout|"rule"|paid\.paid|会员满额礼/,
      )
      assert.ok(msg.nodes.every((n) => !nodes.some((a) => a.id === n.id)))
      assert.ok(
        msg.nodes.some(
          (n) =>
            n.type === 'condition' &&
            n.config.when.rules[1].value === 15000 &&
            n.config.when.rules[1].operator === 'gt',
        ),
      )
      assert.ok(
        msg.nodes.some(
          (n) =>
            n.type === 'coupon' && n.config.limit === 'campaign' && n.config.amountFen === 2000,
        ),
      )
      assert.deepEqual((await send()).at(-1).scenes, done.scenes)
      assert.equal(
        (await request(url, token, { ...input, rehearsal: { ...input.rehearsal, count: 4 } }))
          .status,
        409,
      )
      assert.equal(prompts.length, 1)
      const detail = await api('/ai/workflows/' + saved.id + '/generation-calls')
      assert.equal(detail.length, 1)
      assert.equal(detail[0].messageId, done.messageId)
      assert.equal(detail[0].attempt, 1)
      assert.equal(detail[0].status, 'completed')
      assert.equal((await api('/ai/calls')).length, 1)
      assert.deepEqual(await api('/workflows/' + saved.id), saved)
      for (const table of ['rehearsal_sets', 'rehearsal_runs'])
        assert.deepEqual(await db.query('SELECT id FROM ' + table), [])
    },
  )
})

test('拒绝旧原文、冒用、无效输入、失效画布和未升级存储，无外发', async (t) => {
  await usingModel(
    t,
    () => ({ scenes: [] }),
    async ({ db, request, token, login, url, input, prompts, send, api }) => {
      assert.equal((await request(url, await login('operator-d'), input)).status, 404)
      assert.equal((await request(url, token, { ...input, revision: 2 })).status, 409)
      for (const patch of [
        { instruction: '代我发布' },
        { source: 'model' },
        { rehearsal: undefined },
        { rehearsal: { mode: 'new', angles: ['判定'], count: 1, focus: '' } },
        { document: c.emptyDocument() },
        {
          rehearsal: rehearsalRequest(2, {
            mode: 'replace',
            setVersionId: randomUUID(),
            targetId: 's',
          }),
        },
        ...[0, 1.5, 21].map((count) => ({ rehearsal: rehearsalRequest(count) })),
      ])
        assert.equal((await request(url, token, { ...input, ...patch })).status, 400)
      await db.query('ALTER TABLE rehearsal_sets RENAME TO rehearsal_sets_unavailable')
      const err = (await send()).at(-1)
      assert.equal(err.type, 'error')
      assert.match(err.text, /升级/)
      assert.equal(prompts.length, 0)
      assert.deepEqual(await api('/ai/calls'), [])
    },
  )
})

test('跨批去重、无效项剔除、完整回复只补一次、20 个目标最多五次请求', async (t) => {
  const requests = []
  await usingModel(
    t,
    (context) => {
      requests.push(context.count)
      const base = candidate(context)
      const duplicate = structuredClone(base)
      duplicate.sample.initialState.startAt = '2026-12-17T08:00:00+08:00'
      duplicate.sample.events[0].occurredAt = duplicate.sample.initialState.startAt
      duplicate.sample.events[0].eventId = 'Changed'
      duplicate.sample.events[0].orderId = 'Changed'
      duplicate.sample.expected[0].eventId = 'Changed'
      duplicate.sample.expected[0].orderId = 'Changed'
      duplicate.sample.expected[0].couponsFen = []
      duplicate.risk.eventId = 'Changed'
      return {
        scenes: [
          base,
          duplicate,
          { ...base, targetNodeId: 'missing' },
          { ...base, sample: { ...base.sample, expected: [] } },
          { ...base, verdict: 'passed' },
        ],
      }
    },
    async ({ prompts, send, api }) => {
      const done = (await send({ rehearsal: rehearsalRequest(20) })).at(-1)
      assert.equal(done.type, 'done', done.text)
      assert.deepEqual(requests, [5, 5, 5, 5, 5])
      assert.equal(done.scenes.length, 1)
      assert.equal(done.generation.invalid, 15)
      assert.equal(done.generation.duplicates, 9)
      assert.match(done.generation.notice, /19/)
      assert.ok(done.generation.missing.length)
      assert.deepEqual((await api('/ai/calls')).map((c) => c.attempt).sort(), [1, 2, 3, 4, 5])
      assert.equal(prompts.length, 5)
      const goals = prompts.map((body) => JSON.parse(body.messages.at(-1).content).goals)
      assert.ok(goals.every(Array.isArray))
      assert.match(goals[0].join(' '), /10000/)
      assert.match(goals.slice(1).flat().join(' '), /跨.*零点/)
      assert.match(goals.slice(1).flat().join(' '), /最后一张/)
      assert.equal(new Set(goals.map((g) => g.join(' '))).size, 5)
      assert.doesNotMatch(goals.flat().join(' '), /user.login|未登录|回访/)
    },
  )
})

test('按动态门槛和等待时间分配各批检查目标，入口先满足才检查回访，不带历史内容', async (t) => {
  const plans = []
  await usingModel(
    t,
    (context) => {
      plans.push(context)
      return { scenes: [] }
    },
    async ({ input, send }) => {
      const { nodes } = input.document.definition
      nodes.find((n) => n.id === 'dormant').config.when.rules[0].value = 12
      nodes.find((n) => n.type === 'delay').config = { unit: 'hours', duration: 3 }
      const done = (await send({ rehearsal: rehearsalRequest(20) })).at(-1)
      assert.equal(done.type, 'error')
      assert.equal(plans.length, 5)
      assert.ok(plans.every((p) => Array.isArray(p.goals) && p.goals.length <= p.count))
      assert.equal(new Set(plans.map((p) => p.goals.join(' '))).size, 5)
      const first = plans
        .slice(0, 2)
        .flatMap((p) => p.goals)
        .join(' ')
      for (const offset of [10799, 10800, 10801])
        assert.match(first, new RegExp(String(offset)))
      assert.match(first, /始终未回访/)
      assert.match(first, /user.login/)
      for (const p of plans.filter((p) => p.goals.some((g) => g.includes('user.login')))) {
        assert.match(p.entry, /lastLogin.*13 天/)
      }
      const later = plans
        .slice(2)
        .flatMap((p) => p.goals)
        .join(' ')
      assert.match(later, /两人|多人/)
      assert.match(later, /两次触发|再次触发/)
      assert.doesNotMatch(first + later, /私有|高频|库存不足|30 天|604800/)
    },
    'recall',
  )
})

test('增补按指定重点和未安排的方向分配目标，不重复已生成的金额边界', async (t) => {
  const goals = []
  await usingModel(
    t,
    (context) => {
      goals.push(context.goals[0])
      return { scenes: [] }
    },
    async ({ api, input, send, saved }) => {
      const set = await api('/rehearsals/sets', {
        workflowId: saved.id,
        brief: '',
        requestId: randomUUID(),
        name: '已有三档金额',
        scenes: [10000, 9999, 10001].map((amount) => ({
          ...candidate(input.document.definition, amount),
          risk: undefined,
          question: undefined,
          id: 's' + amount,
          name: '内部场景',
          origin: '手动',
        })),
      })
      for (const priorityAngles of [['库存不足'], []])
        await send({
          rehearsal: rehearsalRequest(1, {
            mode: 'append',
            setVersionId: set.id,
            priorityAngles,
          }),
        })
      assert.equal(goals.length, 4)
      assert.match(goals[0], /库存/)
      assert.match(goals[1], /最后一张/)
      assert.doesNotMatch(goals.join(' '), /内部场景|10000|10001|9999/)
    },
  )
})

test('累计消费查询接受辅助支付和历史订单，未读取订单数据时剔除无关历史', async (t) => {
  await usingModel(
    t,
    (context) => {
      const s = candidate(context)
      const { initialState, events } = s.sample
      initialState.orders = [
        {
          userId: 'A',
          orderId: 'earlier',
          occurredAt: initialState.startAt,
          paidAmountFen: 2000,
        },
      ]
      events.unshift({
        eventId: 'join',
        type: 'user.registered',
        userId: 'A',
        occurredAt: initialState.startAt,
      })
      if (!context.angles.includes('金额边界')) events.pop()
      s.sample.expected = [
        {
          eventId: 'join',
          userId: 'A',
          couponsFen: [2000],
          points: 100,
          sms: 0,
          reason: context.nodes.find((n) => n.type === 'end').id,
        },
      ]
      s.angles = ['条件分支']
      return { scenes: [s] }
    },
    async ({ input, send }) => {
      const { nodes } = input.document.definition
      const query = nodes.find((n) => n.type === 'orders')
      query.type = 'user'
      query.config = {}
      const rule = nodes.find((n) => n.type === 'condition').config.when.rules
      rule[0] = { field: query.id + '.totalFen', operator: 'gte', value: 12000 }
      const done = (await send()).at(-1)
      assert.equal(done.type, 'done', done.text)
      rule[0] = { field: query.id + '.isMember', operator: 'eq', value: true }
      const invalid = (await send({ rehearsal: rehearsalRequest() })).at(-1)
      assert.equal(invalid.type, 'error')
    },
    'welcome',
  )
})

test('拒绝错误触发、无效用户、虚构节点用途、伪造来源与错误时序', async (t) => {
  const invalid = [
    (s) => (s.sample.events[0].type = 'manual'),
    (s) => (s.sample.events[0].userId = 'UNKNOWN'),
    (s) => (s.sample.events[0].paidAmountFen = 0.01),
    (s) => (s.sample.events[0].occurredAt = '2025-01-01T00:00:00Z'),
    (s) => s.sample.events.push({ ...s.sample.events[0] }),
    (s) => (s.expectationSource = 'ai'),
    (s) => (s.check = 'stock'),
    (s) => (s.angles = ['无关方向']),
    (s) =>
      s.sample.events.push({
        ...s.sample.events[0],
        eventId: 'E2',
        orderId: 'O2',
        occurredAt: '2026-12-16T07:59:59+08:00',
      }),
    (s) => (s.sample.initialState.users[0].lastLogin = '2026-12-17T10:00:00+08:00'),
  ]
  await usingModel(
    t,
    (context) => ({
      scenes: invalid.splice(0, 5).map((change) => {
        const s = candidate(context)
        change(s)
        return s
      }),
    }),
    async ({ send, prompts }) => {
      const err = (await send({ rehearsal: rehearsalRequest(5) })).at(-1)
      assert.equal(err.type, 'error')
      assert.match(err.text, /有效|可用|可执行/)
      assert.equal(prompts.length, 2)
    },
  )
})

test('预期必须完整对应触发事件，拒收缺失、重复、错配、编造的结束原因和无关风险', async (t) => {
  const invalid = [
    (s) => delete s.sample.expected,
    (s) => s.sample.expected.push(s.sample.expected[0]),
    (s) => (s.sample.expected[0].userId = 'B'),
    (s) => (s.sample.expected[0].orderId = 'O2'),
    (s) => (s.sample.expected[0].eventId = 'E2'),
    (s) => delete s.sample.expected[0].reason,
    (s) => (s.sample.expected[0].endNodeId = 'issued'),
    (s) => (s.editedFields = [{ eventId: 'E1', field: 'reason' }]),
    (s) => (s.sample.expected[0].reason = '发券完成'),
    (s) => (s.sample.expected[0].reason = s.targetNodeId),
    (s) => (s.risk.field = 'sms'),
    (s) => delete s.question,
    (s) => s.sample.events.push({ ...s.sample.events[0], eventId: 'E2', orderId: 'O2' }),
  ]
  await usingModel(
    t,
    (context) => ({
      scenes: invalid.splice(0, 5).map((change) => {
        const s = candidate(context)
        change(s)
        return s
      }),
    }),
    async ({ send, prompts }) => {
      const total = invalid.length
      while (invalid.length) {
        const err = (await send({ rehearsal: rehearsalRequest(5) })).at(-1)
        assert.equal(err.type, 'error')
        assert.match(err.text, /有效/)
      }
      assert.equal(prompts.length, Math.ceil(total / 10) * 2)
    },
  )
})

test('多笔预期按实际触发顺序展示，拒收零元券与模型附加的调试断言', async (t) => {
  await usingModel(
    t,
    (context) => {
      if (context.batch > 1) return { scenes: [] }
      const multiple = candidate(context, 10001)
      const second = candidate(context, 9999)
      multiple.sample.events.push({
        ...second.sample.events[0],
        eventId: 'E2',
        orderId: 'O2',
        occurredAt: '2026-12-16T08:01:00+08:00',
      })
      multiple.sample.expected.unshift({
        ...second.sample.expected[0],
        eventId: 'E2',
        orderId: 'O2',
      })
      second.sample.expected[0].couponsFen = [0]
      const extra = [{ path: ['paid'] }, { actions: [] }, { pointEntries: 0 }].map((fields) => {
        const scene = candidate(context, 9999)
        Object.assign(scene.sample.expected[0], fields)
        return scene
      })
      return { scenes: [multiple, second, ...extra] }
    },
    async ({ send }) => {
      const done = (await send({ rehearsal: rehearsalRequest(5) })).at(-1)
      assert.equal(done.type, 'done', done.text)
      assert.deepEqual(
        done.scenes[0].sample.expected.map((e) => e.eventId),
        ['E1', 'E2'],
      )
      assert.equal(done.generation.invalid, 4)
      assert.equal(done.scenes.length, 1)
    },
  )
})

test('智能分类决定发券路径时只提供建议，模型不能自行声明已核实的规则', async (t) => {
  await usingModel(
    t,
    (context) => {
      const raw = candidate(context, 11000)
      raw.angles = ['条件分支']
      const coupon = context.nodes.find((n) => n.type === 'coupon')
      raw.sample.expected[0].couponsFen = [2000]
      raw.sample.expected[0].reason = context.edges.find((e) => e.source === coupon.id).target
      // A can consume at most one of the two coupons. B qualifies regardless of classification.
      const second = { userId: 'B', orderId: 'O2', eventId: 'E2' }
      raw.sample.initialState.users.push({ userId: 'B', isMember: true })
      raw.sample.events.push({ ...raw.sample.events[0], ...second, paidAmountFen: 12000 })
      raw.sample.expected.push({ ...raw.sample.expected[0], ...second, couponsFen: [] })
      const scarce = structuredClone(raw)
      scarce.sample.initialState.openingStock = 1
      scarce.sample.expected[1].reason = context.edges.find(
        (edge) => edge.sourcePort === 'no',
      ).target
      return {
        scenes: context.batch === 1 ? [{ ...raw, uncertainFields: [] }, raw, scarce] : [],
      }
    },
    async ({ send, input, api, saved }) => {
      const { definition } = input.document
      const classify = c.createNode('classify')
      const points = c.createNode('points')
      definition.nodes.push(points, classify)
      input.document.layout[points.id] = { x: 0, y: 5 }
      definition.edges.push({ source: points.id, sourcePort: 'next', target: classify.id })
      input.document.layout[classify.id] = { x: 10, y: 10 }
      definition.edges.find((e) => e.target === 'condition').target = points.id
      definition.edges.push({ source: classify.id, sourcePort: 'next', target: 'condition' })
      const when = definition.nodes.find((n) => n.type === 'condition').config.when
      when.logic = 'or'
      when.rules = [
        {
          field: classify.id + '.category',
          operator: 'eq',
          value: classify.config.categories[0],
        },
        { field: 'paid.paidAmountFen', operator: 'gte', value: 12000 },
      ]
      const done = (await send({ rehearsal: rehearsalRequest(3) })).at(-1)
      assert.equal(done.type, 'done', done.text)
      assert.equal(done.generation.invalid, 1)
      assert.equal(done.scenes.length, 2)
      const [scene, scarce] = done.scenes
      assert.deepEqual(scarce.uncertainFields, [
        { eventId: 'E1', field: 'couponsFen' },
        { eventId: 'E2', field: 'couponsFen', fixedExit: true },
      ])
      assert.equal(scarce.sample.expected[1].endNodeId, 'issued')
      assert.equal(scarce.sample.expected[1].reason, undefined)
      assert.equal(scene.sample.expected[0].points, 100)
      assert.deepEqual(scene.sample.expected[1].couponsFen, [2000])
      assert.deepEqual(scene.uncertainFields, [{ eventId: 'E1', field: 'couponsFen' }])
      const set = await api('/rehearsals/sets', {
        workflowId: saved.id,
        requestId: randomUUID(),
        sourceDefinition: definition,
        name: '待核对',
        brief: '',
        scenes: [scene, scarce],
      })
      const run = await api('/rehearsals/runs', {
        workflowId: saved.id,
        setVersionId: set.id,
        requestId: randomUUID(),
        definitionSnapshot: definition,
        sceneIds: [scene.id],
      })
      assert.equal(run.summary.risk, 1)
      assert.equal(run.summary.failed, 0)
      assert.equal(run.summary.questions, 1)
      points.config.points = 200
      const retry = await api('/rehearsals/runs', {
        workflowId: saved.id,
        setVersionId: set.id,
        requestId: randomUUID(),
        definitionSnapshot: definition,
        sceneIds: [scene.id],
      })
      assert.equal(retry.summary.failed, 1)
      assert.equal(retry.summary.questions, 1)
      assert.equal(retry.results[0].checks.find((c) => c.status === 'risk').field, 'couponsFen')
      assert.match(retry.results[0].checks.find((c) => c.status === 'failed').message, /积分/)
      points.config.points = 100
      when.rules = [{ field: 'paid.paidAmountFen', operator: 'gt', value: 12000 }]
      const changed = await api('/rehearsals/runs', {
        workflowId: saved.id,
        setVersionId: set.id,
        requestId: randomUUID(),
        definitionSnapshot: definition,
        sceneIds: [scene.id],
      })
      assert.equal(changed.summary.failed, 1)
      assert.equal(changed.summary.questions, 1)
      assert.equal(changed.results[0].checks.find((c) => c.status === 'failed').eventId, 'E2')
      const wrongExit = await api('/rehearsals/runs', {
        workflowId: saved.id,
        setVersionId: set.id,
        requestId: randomUUID(),
        definitionSnapshot: definition,
        sceneIds: [scarce.id],
      })
      assert.equal(wrongExit.summary.failed, 1)
      assert.equal(wrongExit.summary.questions, 2)
      const failure = wrongExit.results[0].checks.find((c) => c.status === 'failed')
      assert.equal(failure.eventId, 'E2')
      assert.match(failure.message, /结束分支/)
      const corrected = c.caseExpectations(scarce, [
        { sceneId: scarce.id, eventId: 'E2', field: 'couponsFen', expected: [2000] },
      ])
      assert.equal(corrected[1].endNodeId, 'issued')
    },
  )
})

test('在线建议两单都发券，入选前按活动限领、门槛及库存逐笔纠正，复测不按改图重算', async (t) => {
  await usingModel(
    t,
    (context) => {
      const repeat = (acrossDay) => {
        const s = candidate(context, 10001)
        const ids = { eventId: 'E2', orderId: 'O2' }
        s.sample.events.push({
          ...s.sample.events[0],
          ...ids,
          occurredAt: acrossDay ? '2026-12-17T00:01:00+08:00' : '2026-12-16T08:01:00+08:00',
        })
        s.sample.expected.push({ ...s.sample.expected[0], ...ids })
        return s
      }
      const empty = candidate(context, 10001)
      empty.sample.initialState.openingStock = 0
      const under = candidate(context, 9999)
      under.sample.expected = candidate(context, 10001).sample.expected
      return { scenes: [repeat(false), repeat(true), empty, under] }
    },
    async ({ send, prompts, api, input, saved, db }) => {
      input.document.definition.nodes.find((n) => n.id === 'excluded').config.reason =
        ' 未达标 '
      const done = (await send({ rehearsal: rehearsalRequest(4) })).at(-1)
      assert.equal(done.type, 'done', done.text)
      assert.deepEqual(
        done.scenes.map((s) => s.sample.expected.map((e) => e.couponsFen)),
        [[[2000], []], [[2000], []], [[]], [[]]],
      )
      assert.deepEqual(
        done.scenes.map((s) => s.sample.expected.at(-1).reason),
        ['已领取', '已领取', '库存不足', '未达标'],
      )
      assert.deepEqual(done.scenes[0].uncertainFields, [])
      assert.match(prompts[0].messages[0].content, /campaign.*活动.*day.*北京.*order/)
      assert.deepEqual(await db.query('SELECT id FROM rehearsal_runs'), [])
      const set = await api('/rehearsals/sets', {
        workflowId: saved.id,
        requestId: randomUUID(),
        name: '限领核对',
        brief: '',
        scenes: done.scenes,
        sourceDefinition: input.document.definition,
      })
      const run = (definitionSnapshot) =>
        api('/rehearsals/runs', {
          workflowId: saved.id,
          requestId: randomUUID(),
          setVersionId: set.id,
          definitionSnapshot,
          sceneIds: done.scenes.map((s) => s.id),
        })
      const original = await run(input.document.definition)
      assert.equal(original.summary.passed, 4)
      const changed = structuredClone(input.document.definition)
      changed.nodes.find((n) => n.type === 'coupon').config.limit = 'day'
      const retry = await run(changed)
      assert.equal(retry.summary.failed, 1)
      assert.equal(retry.results[1].verdict, 'failed')
      assert.equal(prompts.length, 1)
    },
  )
})

test('保存、追加、替换按原组去重，原样复测不再请求模型', async (t) => {
  let amounts = [10000, 10000, 9999, 10001]
  await usingModel(
    t,
    (context) => ({ scenes: [candidate(context, amounts.shift())] }),
    async ({ api, send, prompts, saved, input }) => {
      const done = (await send()).at(-1)
      const set = await api('/rehearsals/sets', {
        workflowId: saved.id,
        brief: '',
        requestId: randomUUID(),
        name: '会员活动',
        scenes: done.scenes,
      })
      const id = set.scenes[0].id
      const append = (
        await send({ rehearsal: rehearsalRequest(1, { mode: 'append', setVersionId: set.id }) })
      ).at(-1)
      assert.equal(append.generation.duplicates, 1)
      assert.equal(append.scenes[0].sample.events[0].paidAmountFen, 9999)
      const replace = (
        await send({
          rehearsal: rehearsalRequest(1, {
            mode: 'replace',
            setVersionId: set.id,
            targetId: id,
          }),
        })
      ).at(-1)
      assert.equal(replace.scenes[0].id, id)
      assert.equal(replace.scenes[0].sample.events[0].paidAmountFen, 10001)
      assert.deepEqual((await api('/rehearsals/sets/' + set.id)).scenes, done.scenes)
      for (let i = 0; i < 2; i++) {
        const r = await api('/rehearsals/runs', {
          workflowId: saved.id,
          requestId: randomUUID(),
          definitionSnapshot: input.document.definition,
          setVersionId: set.id,
          sceneIds: [id],
        })
        assert.equal(r.done, true)
        assert.equal(r.results[0].state.actions.length, 1)
      }
      assert.equal(prompts.length, 4)
    },
  )
})

test('召回生成按当前条件和复查窗口规划，拒绝无关方向和隐私外发', async (t) => {
  await usingModel(
    t,
    (context) => ({
      scenes: [
        {
          purpose: '核实 30 天边界',
          angles: ['未登录天数'],
          check: 'business',
          question: '此时是否应收到提醒？',
          risk: { eventId: 'M', field: 'sms' },
          targetNodeId: context.nodes.find((n) => n.type === 'condition').id,
          sample: {
            name: '恰好 30 天',
            expected: [
              {
                eventId: 'M',
                userId: 'A',
                couponsFen: [],
                points: 0,
                sms: 0,
                reason: context.nodes.find((n) => n.type === 'end').id,
              },
            ],
            initialState: {
              startAt: '2026-12-31T10:00:00+08:00',
              openingStock: 0,
              users: [{ userId: 'A', isMember: true, lastLogin: '2026-12-01T10:00:00+08:00' }],
            },
            events: [
              {
                eventId: 'M',
                userId: 'A',
                type: 'manual',
                occurredAt: '2026-12-31T10:00:00+08:00',
              },
            ],
          },
        },
      ],
    }),
    async ({ send, prompts }) => {
      const done = (await send()).at(-1)
      assert.equal(done.type, 'done', done.text)
      const summary = prompts[0].messages.at(-1).content
      assert.match(summary, /未登录天数/)
      assert.match(summary, /回访/)
      assert.match(summary, /复查|到期/)
      assert.match(summary, /259200[01]/)
      const { goals, entry } = JSON.parse(summary)
      assert.match(goals.join(' '), /2026-11-01T08:00:00/)
      assert.match(entry, /2026-10-31T08:00:00/)
      assert.doesNotMatch(
        summary,
        /最近 90 天的|高频|库存不足|积分|召回成功|未召回|classify.category/,
      )
      assert.equal(done.scenes[0].targetNodeId, 'dormant')
      assert.equal(done.scenes[0].sample.expected[0].reason, '无需召回')
    },
    'recall',
  )
})

test('生成中断、限流和认证失败保留已完成批次且不付费重试', async (t) => {
  let index = 0
  await usingModel(
    t,
    (context) => {
      index++
      if (index === 1) return { scenes: [candidate(context)] }
      if (index === 2)
        return new Response(
          'data: {"choices":[{"delta":{"content":"{}"},"finish_reason":"stop"}]}\n\n',
        )
      return new Response('', { status: [429, 401, 504][index - 3] })
    },
    async ({ send, prompts }) => {
      const frames = await send({ rehearsal: rehearsalRequest(10) })
      assert.equal(frames.at(-1).type, 'error')
      assert.equal(frames.find((f) => f.scenes)?.scenes.length, 1)
      for (const code of ['rate_limit', 'authentication', 'timeout']) {
        const result = (await send({ rehearsal: rehearsalRequest(5) })).at(-1)
        assert.equal(result.call.diagnostics.errorCode, code)
      }
      assert.equal(prompts.length, 5)
    },
  )
})

test('画布修订变化或撤权时拒收返回结果，无新增批次', async (t) => {
  let update
  await usingModel(
    t,
    async (context) => {
      await update()
      return { scenes: [candidate(context)] }
    },
    async ({ send, input, saved, api, db, prompts }) => {
      update = () =>
        api(
          '/workflows/' + saved.id + '/draft',
          { title: '新标题', brief: '', document: saved.document, baseRevision: 1 },
          'PUT',
        )
      const old = (await send({ rehearsal: rehearsalRequest(6) })).at(-1)
      assert.equal(old.type, 'error')
      assert.equal(old.status, 409)
      assert.equal(old.scenes, undefined)
      update = () =>
        db.query(
          'DELETE FROM user_roles WHERE user_id=(SELECT owner_id FROM workflows WHERE id=$1)',
          [saved.id],
        )
      const denied = (await send({ revision: 2, rehearsal: rehearsalRequest(6) })).at(-1)
      assert.equal(denied.status, 403)
      assert.equal(prompts.length, 2)
    },
  )
})

test('重复点击、停止生成不发第二次请求，不接受迟到结果', { timeout: 12000 }, async (t) => {
  const waiting = Promise.withResolvers()
  await usingModel(
    t,
    async (_context, _body, signal) => {
      waiting.resolve()
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      throw Error('stopped')
    },
    async ({ request, token, url, input, prompts, api, db }) => {
      const res = await request(url, token, input)
      await waiting.promise
      const duplicate = await request(url, token, input)
      assert.equal(duplicate.status, 409)
      await res.body.cancel()
      for (let i = 0; i < 80; i++) {
        const [call] = await api('/ai/calls')
        if (call?.status === 'cancelled') break
        await wait(50)
      }
      assert.equal(prompts.length, 1)
      assert.equal((await api('/ai/calls'))[0].status, 'cancelled')
      assert.deepEqual(await db.query('SELECT id FROM rehearsal_sets'), [])
    },
  )
})

test('连续触发按各自登录窗口区分，跨日仅改变间隔天数时不凑数', async () => {
  const { scenarioIdentity } = await import('../apps/api/dist/preflight-plan.js')
  const key = scenarioIdentity(c.template('recall').definition)
  const at = (day) => new Date(Date.UTC(2026, 11, 1 + day)).toISOString()
  const visits = (login) => ({
    sample: {
      initialState: {
        users: [{ userId: 'A', lastLogin: at(-31) }],
        startAt: at(0),
        openingStock: 0,
      },
      events: [0, login, 35].map((d, i) => ({
        type: i === 1 ? 'user.login' : 'manual',
        occurredAt: at(d),
        userId: 'A',
      })),
    },
  })
  assert.notEqual(key(visits(2)), key(visits(6)))
  const reward = scenarioIdentity(c.template('reward').definition)
  const next = (day) => {
    const item = candidate({ nodes: [{ type: 'condition', id: 'gate' }] })
    item.sample.events.push({
      ...item.sample.events[0],
      eventId: 'E2',
      orderId: 'O2',
      occurredAt: at(15 + day),
    })
    return reward(item)
  }
  assert.equal(next(1), next(2))
  assert.notEqual(next(0), next(1))
})

test('检查报告带入限领风险，只有一个场景也优先复现，多选时兼顾门槛', async () => {
  const { planFor } = await import('../apps/api/dist/preflight-plan.js')
  const d = c.template('reward').definition
  const coupon = d.nodes.find((n) => n.type === 'coupon')
  function goals(count) {
    const plan = planFor(
      d,
      rehearsalRequest(count, { priorityNodeIds: ['coupon', 'condition'] }),
    )
    return plan.nextFocus(count, plan.data.angles).goals
  }
  coupon.config.limit = 'day'
  assert.match(goals(1)[0], /同人.*跨.*零点/)
  assert.match(goals(5).join(' '), /10000/)
  assert.match(goals(5).join(' '), /同人.*跨.*零点/)
  coupon.config.limit = 'order'
  assert.match(goals(1)[0], /同人.*不同订单/)
  coupon.config.limit = 'campaign'
  assert.doesNotMatch(goals(1)[0], /跨.*零点|不同订单/)
})
