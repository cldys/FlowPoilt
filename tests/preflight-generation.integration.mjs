import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
import test from 'node:test'
import c from '../packages/contracts/dist/index.js'
import { withHttp } from './http-fixture.mjs'
import { fixture } from './runtime-fixture.mjs'

const instruction = '会员单笔实付满 150 元发一张 20 元券，活动期间每人限领一次。'
const rehearsal = {
  mode: 'append',
  angles: ['重复领取'],
  count: 1,
  focus: '同一会员次日再次达标',
}
const candidate = {
  purpose: '测试次日再次付款不重复发券',
  basis: '活动期间每人限领一次',
  angles: ['重复领取'],
  sample: {
    name: '跨日复购',
    initialState: {
      startAt: '2026-12-16T08:00:00+08:00',
      openingStock: 2,
      users: [{ userId: 'A', isMember: true }],
    },
    events: [1, 2].map((i) => ({
      type: 'order.paid',
      eventId: 'E' + i,
      userId: 'A',
      orderId: 'O' + i,
      paidAmountFen: 18000,
      occurredAt: '2026-12-' + (15 + i) + 'T10:00:00+08:00',
    })),
    expected: [1, 2].map((i) => ({
      eventId: 'E' + i,
      userId: 'A',
      orderId: 'O' + i,
      couponsFen: i === 1 ? [2000] : [],
      points: 0,
      sms: 0,
    })),
  },
}

async function usingModel(t, run, { replay = false } = {}) {
  const prompts = []
  const replies = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    prompts.push(JSON.parse(body))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const frame = (data) =>
      res.write(
        'data: ' +
          JSON.stringify({
            choices: [{ delta: { content: JSON.stringify(data) }, finish_reason: 'stop' }],
          }) +
          '\n\n',
      )
    const reply = replies.shift()
    if (typeof reply === 'function') await reply(frame, res)
    else frame(reply)
    if (!res.destroyed) res.end('data: [DONE]\n\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const cfg = {
    FLOWPILOT_AI_PROVIDER: 'local',
    FLOWPILOT_MODEL_PORT: String(server.address().port),
    FLOWPILOT_MODEL_NAME: 'controlled-test',
  }
  for (const key of Object.keys(cfg)) {
    const prev = process.env[key]
    t.after(() => {
      if (prev === undefined) delete process.env[key]
      else process.env[key] = prev
    })
  }
  Object.assign(process.env, cfg)
  await withHttp(t, async (ctx) => {
    const { api, token } = await fixture(ctx)
    const document = c.template('reward')
    document.definition.nodes.find((n) => n.type === 'coupon').config.amountFen = 98765
    const saved = await api('/workflows', {
      title: '历史私有字段',
      brief: '私有草稿原文',
      document,
    })
    const session = await api('/ai/sessions', { workflowId: saved.id })
    const url = '/ai/sessions/' + session.id + '/messages'
    const input = {
      source: 'preflight',
      instruction,
      revision: saved.revision,
      document,
      rehearsal,
    }
    async function send(changes = {}) {
      const res = await ctx.request(url, token, { ...input, ...changes })
      assert.equal(res.status, 200)
      return (await res.text())
        .trim()
        .split('\n\n')
        .map((e) => JSON.parse(e.slice(6)))
    }
    await run({ ...ctx, api, token, session, saved, url, input, send, prompts, replies })
    if (!replay) {
      assert.deepEqual(await ctx.db.query('SELECT id FROM rehearsal_sets'), [])
      assert.deepEqual(await ctx.db.query('SELECT id FROM rehearsal_runs'), [])
    }
    assert.deepEqual(await ctx.db.query('SELECT id FROM simulation_runs'), [])
    assert.deepEqual(await ctx.db.query('SELECT * FROM demo_actions'), [])
  })
}

test('主动生成仅发送本次原文、关注方向及必要拓扑，支持多事件和单条替换', async (t) => {
  await usingModel(
    t,
    async ({
      api,
      session,
      saved,
      prompts,
      replies,
      input,
      url,
      send,
      request,
      token,
      login,
    }) => {
      assert.ok(session.available)
      assert.equal(prompts.length, 0)
      assert.equal((await request(url, await login('operator-d'), input)).status, 404)
      const mismatch = (await send({ document: c.template('welcome') })).at(-1)
      assert.equal(mismatch.type, 'error')
      assert.match(mismatch.text, /触发/)
      for (const changes of [
        { source: 'model' },
        { revision: 1, rehearsal: { ...rehearsal, count: 0 } },
        { rehearsal: { ...rehearsal, count: 2, mode: 'replace' } },
      ])
        assert.equal((await request(url, token, { ...input, ...changes })).status, 400)
      assert.equal(prompts.length, 0)
      replies.push({ scenes: [candidate] }, { scenes: [candidate] })
      for (const mode of ['append', 'replace']) {
        const events = await send({ rehearsal: { ...rehearsal, mode } })
        assert.ok(events.some((e) => e.type === 'tool' && e.text.includes('场景')))
        const result = events.at(-1)
        assert.equal(result.type, 'done', result.text)
        assert.equal(result.scenes.length, 1)
        const scene = c.rehearsalScene.parse(result.scenes[0])
        assert.deepEqual(scene.sample, candidate.sample)
        assert.match(scene.purpose, /活动期间每人限领一次/)
        assert.match(scene.origin, /controlled-test/)
        assert.equal(result.patch, undefined)
        assert.equal(result.call.promptVersion, 'preflight-v2')
        const { messages, tools } = prompts.at(-1)
        assert.equal(messages.length, 2)
        assert.equal(tools, undefined)
        const context = JSON.parse(messages.at(-1).content)
        assert.equal(context.rule, instruction)
        assert.deepEqual(context.rehearsal, { ...rehearsal, mode })
        assert.match(JSON.stringify(context), /paidAmountFen/)
        assert.doesNotMatch(
          JSON.stringify(context),
          /98765|私有|历史|layout|workflowId|sample|expected/,
        )
      }
      assert.equal(prompts.length, 2)
      assert.equal((await api('/ai/calls')).length, 2)
      assert.deepEqual(await api('/workflows/' + saved.id), saved)
    },
  )
})

test('无效引用、触发、动作时刻、规则依据、角度、混入残缺项均拒绝整批，澄清后可重试', async (t) => {
  await usingModel(t, async ({ send, replies }) => {
    for (const edit of [
      (row) => {
        row.basis = '实付满 150 元'
        row.sample.events[0].paidAmountFen = 14999
      },
      (row) => {
        row.sample.initialState.users[0].isMember = false
      },
      (row) => {
        row.sample.initialState.openingStock = 0
      },
      (row) => {
        row.sample.expected[1].couponsFen = [2000]
      },
      (row) => {
        row.sample.expected[0].couponsFen = [3000]
      },
      (row) => {
        row.sample.expected[0].sms = 1
      },
      (row) => {
        row.sample.expected[0].orderId = 'unknown'
      },
      (row) => {
        row.sample.expected[0].userId = 'other'
      },
      (row) => {
        row.sample.expected.pop()
      },
      (row) => {
        row.sample.expected[0].actions = [{ kind: 'coupon', at: '2026-12-01T00:00:00Z' }]
      },
      (row) => {
        row.sample.expected[0].actions = []
      },
      (row) => {
        row.sample.events.reverse()
      },
      (row) => {
        row.sample.events[0] = {
          type: 'user.login',
          userId: 'A',
          eventId: 'E1',
          occurredAt: row.sample.events[0].occurredAt,
        }
      },
      (row) => {
        row.basis = '每天限领一次'
      },
      (row) => {
        row.angles = ['库存不足']
      },
    ]) {
      const invalid = structuredClone(candidate)
      edit(invalid)
      replies.push({ scenes: [candidate, invalid] })
      const result = (await send({ rehearsal: { ...rehearsal, count: 2 } })).at(-1)
      assert.equal(result.type, 'error', JSON.stringify(invalid))
      assert.equal(result.scenes, undefined)
    }
    replies.push({ questions: ['是否按日限领？'] }, { scenes: [candidate] })
    assert.ok((await send()).some((e) => e.type === 'text' && e.text.includes('是否按日限领')))
    assert.equal((await send()).at(-1).scenes.length, 1)
  })
})

test('按独立原文拒绝错误的跨日次数、分层面额、查单时刻、召回状态和组合顺序', async (t) => {
  await usingModel(t, async ({ send, replies }) => {
    for (const [key, rule, id, wrong] of [
      [
        'reward',
        '会员单笔实付满 150 元发一张 20 元券，每天每人限领一次。',
        'next-day',
        (sample) => {
          sample.expected[1].couponsFen = []
        },
      ],
      [
        'levels',
        '非会员不发券。LV5 及以上会员发 100 元券，LV3 至 LV4 发 50 元券，其他会员发 10 元券。每人只发一张。',
        'level-5',
        (sample) => {
          sample.expected[0].couponsFen = [5000]
        },
      ],
      [
        'welcome',
        '注册即发一张 20 元优惠券。72 小时后查询新订单，已支付则赠送 100 积分，否则发送一条优惠券提醒。',
        'registration-1',
        (sample) => {
          sample.expected[0].actions[1].at = sample.initialState.startAt
        },
      ],
      [
        'recall',
        '超过 30 天未登录才发送模拟提醒。7 天后重查登录状态，判断是否召回成功。',
        'back',
        (sample) => {
          sample.expected[0].reason = '未召回'
        },
      ],
      [
        'bundle',
        '手动发放一张 20 元优惠券，每人活动期间限领一次。仅在发券成功后，给同一用户赠送 100 积分，再发送一条模拟短信。',
        'bundle',
        (sample) => {
          sample.expected[0].actions.reverse()
        },
      ],
    ]) {
      const document = c.template(key)
      const { angles, count } = c.recommendScenes(rule, document.definition)
      const request = { mode: 'new', angles, count, focus: '' }
      const { scenes } = c.generateScenes(rule, document.definition, request)
      const candidates = scenes.map(({ sample, angles, purpose }) => ({
        sample,
        angles,
        purpose,
        basis: rule,
      }))
      const invalid = structuredClone(candidates[scenes.findIndex((s) => s.id === id)])
      wrong(invalid.sample)
      const input = { document, instruction: rule, rehearsal: request }
      replies.push({ scenes: candidates }, { scenes: [invalid] })
      const valid = (await send(input)).at(-1)
      assert.equal(valid.type, 'done', key + ' ' + valid.text)
      const error = (await send(input)).at(-1)
      assert.equal(error.type, 'error', key)
      assert.match(error.text, /预期.*原文/)
    }
  })
})

test('生成后保存、读取同一组并独立运行两次均不再调用模型', async (t) => {
  await usingModel(
    t,
    async ({ api, saved, send, replies, prompts, db }) => {
      replies.push({ scenes: [candidate] })
      const { scenes } = (await send()).at(-1)
      assert.equal(prompts.length, 1)
      const calls = await db.query('SELECT id FROM ai_calls')
      assert.equal(calls.length, 1)
      const workflowId = saved.id
      const set = await api('/rehearsals/sets', {
        workflowId,
        name: '已确认依据',
        brief: instruction,
        scenes,
        requestId: randomUUID(),
      })
      const stored = await api('/rehearsals/sets/' + set.id)
      assert.deepEqual(stored.scenes, scenes)
      const runs = []
      for (let i = 0; i < 2; i++) {
        const run = await api('/rehearsals/runs', {
          workflowId,
          setVersionId: stored.id,
          sceneIds: stored.scenes.map((s) => s.id),
          definitionSnapshot: c.template('reward').definition,
          requestId: randomUUID(),
        })
        assert.equal(run.done, true)
        assert.equal(run.results[0].status, 'passed')
        runs.push(run.id)
      }
      assert.notEqual(runs[0], runs[1])
      assert.equal(prompts.length, 1)
      assert.deepEqual(await db.query('SELECT id FROM ai_calls'), calls)
    },
    { replay: true },
  )
})

test('停止场景生成和过期草稿均不采纳模型结果', { timeout: 20000 }, async (t) => {
  await usingModel(t, async ({ db, input, request, token, url, api, send, saved, replies }) => {
    const started = Promise.withResolvers()
    replies.push(async (_, res) => {
      res.write('data: {"choices":[{"delta":{"content":"{"}}]}\n\n')
      started.resolve()
      await new Promise((resolve) => res.once('close', resolve))
    })
    const response = await request(url, token, input)
    assert.equal(response.status, 200)
    await started.promise
    await response.body.cancel()
    for (let i = 0; i < 50; i++) {
      if ((await api('/ai/calls'))[0]?.status === 'cancelled') break
      await wait(40)
    }
    assert.equal((await api('/ai/calls'))[0].status, 'cancelled')
    replies.push(async (frame) => {
      await api(
        '/workflows/' + saved.id + '/draft',
        {
          baseRevision: saved.revision,
          title: '修订',
          brief: instruction,
          document: input.document,
        },
        'PUT',
      )
      frame({ scenes: [candidate] })
    })
    const result = (await send()).at(-1)
    assert.equal(result.type, 'error')
    assert.match(result.text, /修订/)
    assert.equal(result.scenes, undefined)
    assert.equal((await request(url, token, input)).status, 409)
    assert.deepEqual(
      (
        await db.query(
          "SELECT status FROM ai_messages WHERE source='preflight' ORDER BY created_at",
        )
      ).map((r) => r.status),
      ['cancelled', 'failed'],
    )
  })
})
