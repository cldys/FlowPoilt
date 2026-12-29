import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import c from '../packages/contracts/dist/index.js'
import { withHttp } from './http-fixture.mjs'
import { candidate, controlledOnline, rehearsalRequest } from './preflight-fixture.mjs'
import { fixture } from './runtime-fixture.mjs'

// Explicit opt-in: at most 3 + 5 billable requests. Each case gets a disposable database.
const live = process.env.FLOWPILOT_REHEARSAL_LIVE === '1'
const runs = '/rehearsals/runs'

function customPayment() {
  const nodes = [
    { id: 'purchase', type: 'paid', config: {} },
    {
      id: 'eligible',
      type: 'condition',
      config: {
        when: {
          logic: 'and',
          rules: [{ field: 'purchase.paidAmountFen', operator: 'gt', value: 10000 }],
        },
      },
    },
    {
      id: 'benefit',
      type: 'coupon',
      config: { template: '合成测试券', amountFen: 3000, limit: 'day' },
    },
    { id: 'finish', type: 'end', config: { reason: '已尝试发放' } },
    { id: 'skip', type: 'end', config: { reason: '未达到门槛' } },
  ]
  const edges = [
    { source: 'purchase', sourcePort: 'next', target: 'eligible' },
    { source: 'eligible', sourcePort: 'yes', target: 'benefit' },
    { source: 'eligible', sourcePort: 'no', target: 'skip' },
    { source: 'benefit', sourcePort: 'next', target: 'finish' },
  ]
  return c.workflowDocument.parse({
    definition: { schemaVersion: 1, nodes, edges },
    layout: Object.fromEntries(nodes.map(({ id }, i) => [id, { x: 0, y: i * 120 }])),
  })
}

function controlledBatch(context) {
  const scenes = [0, -1, 1].slice(0, context.count).map((offset) => {
    const scene = candidate(context, 15000 + offset)
    if (context.nodes.some((n) => n.type === 'paid')) return scene
    scene.angles = ['未登录天数']
    scene.purpose = '核对未登录门槛'
    if (offset === 0) {
      scene.question = '恰好 30 天未登录时也应发提醒吗？'
      scene.risk = { eventId: 'E1', field: 'sms' }
    }
    const { initialState } = scene.sample
    const elapsed = 30 * 86400 + offset
    scene.sample.name = '未登录 ' + elapsed + ' 秒'
    initialState.users[0].lastLogin = new Date(
      Date.parse(initialState.startAt) - elapsed * 1000,
    ).toISOString()
    scene.sample.events = [
      { type: 'manual', userId: 'A', eventId: 'E1', occurredAt: initialState.startAt },
    ]
    const ends = context.nodes.filter((n) => n.type === 'end')
    scene.sample.expected = [
      {
        eventId: 'E1',
        userId: 'A',
        couponsFen: [],
        points: 0,
        sms: offset > 0 ? 1 : 0,
        reason: offset > 0 ? ends.at(-1).id : ends[0].id,
      },
    ]
    return scene
  })
  return { scenes }
}

async function generate(t, { api, token, request }, flow, document, count) {
  const session = await api('/ai/sessions', { workflowId: flow.id })
  assert.equal(session.online, true)
  const res = await request('/ai/sessions/' + session.id + '/messages', token, {
    source: 'preflight',
    instruction: '生成场景',
    revision: flow.revision,
    document,
    rehearsal: rehearsalRequest(count),
  })
  assert.equal(res.status, 200)
  const events = (await res.text())
    .trim()
    .split('\n\n')
    .map((frame) => JSON.parse(frame.slice(6)))
  const last = events.at(-1)
  const calls = (await api('/ai/calls')).sort((a, b) => a.attempt - b.attempt)
  t.diagnostic(
    JSON.stringify({
      requested: count,
      calls: calls.map(
        ({
          attempt,
          model,
          promptVersion,
          status,
          inputTokens,
          outputTokens,
          elapsedMs,
          diagnostics,
        }) => ({
          attempt,
          model,
          promptVersion,
          status,
          inputTokens,
          outputTokens,
          elapsedMs,
          error: diagnostics?.errorCode,
        }),
      ),
      validated: events
        .filter((e) => e.type === 'tool' && e.scenes)
        .map((e) => e.scenes.length),
    }),
  )
  assert.equal(last.type, 'done', last.text)
  const { scenes, generation } = last
  assert.ok(scenes.length > 0 && scenes.length <= count)
  assert.equal(generation.requested, count)
  assert.equal(calls.length, generation.batches)
  assert.ok(calls.length > 0 && calls.length <= Math.ceil(count / 5) + 1)
  assert.ok(
    calls.every(
      (call, i) =>
        call.attempt === i + 1 &&
        call.messageId === last.messageId &&
        call.status === 'completed' &&
        call.promptVersion === 'preflight-v4',
    ),
  )
  for (const { check, targetNodeId, expectationSource, sample } of scenes) {
    assert.ok(check && targetNodeId)
    assert.equal(expectationSource, 'ai')
    const trigger = document.definition.nodes.some((n) => n.type === 'paid')
      ? 'order.paid'
      : 'manual'
    const ids = sample.events.filter((e) => e.type === trigger).map((e) => e.eventId)
    assert.ok(ids.length > 0)
    assert.deepEqual(sample.expected.map((e) => e.eventId).sort(), ids.sort())
    assert.ok(
      sample.expected.every((e) =>
        document.definition.nodes.some((n) => n.type === 'end' && n.id === e.endNodeId),
      ),
    )
    if (trigger === 'manual')
      assert.ok(
        sample.expected.every((e) => ['无需召回', '召回成功', '未召回'].includes(e.reason)),
      )
  }
  t.diagnostic(
    JSON.stringify({
      ...generation,
      valid: scenes.length,
      angles: [...new Set(scenes.flatMap((s) => s.angles))],
    }),
  )
  return {
    scenes,
    generation: { requested: count, valid: scenes.length, notice: generation.notice },
  }
}

async function runAll(api, set, definitionSnapshot) {
  const sceneIds = set.scenes.map((s) => s.id)
  let run = await api(runs, {
    workflowId: set.workflowId,
    setVersionId: set.id,
    sceneIds,
    definitionSnapshot,
    requestId: randomUUID(),
  })
  while (!run.done) {
    const before = run.completed
    run = await api(runs + '/' + run.id + '/advance', { version: run.version })
    assert.ok(run.completed > before && run.completed <= sceneIds.length)
  }
  assert.equal(run.scope, 'full')
  assert.equal(run.completed, sceneIds.length)
  assert.equal(run.summary.errors, 0)
  assert.equal(run.summary.pending, 0)
  assert.deepEqual(run.definitionSnapshot, definitionSnapshot)
  assert.deepEqual(run.sceneIds, sceneIds)
  for (const result of run.results) {
    const scene = set.scenes.find((s) => s.id === result.sceneId)
    assert.equal(result.assertions.length, scene.sample.expected.length)
  }
  return run
}

for (const [name, count] of [
  ['自定义', 10],
  ['召回', 20],
]) {
  test(
    (live ? '真实在线' : '受控响应') +
      ' · ' +
      name +
      ' · 生成、保存、整组预演、确认风险和改图复测',
    async (t) => {
      assert.equal(process.env.NODE_ENV, 'test')
      assert.ok(
        process.env.FLOWPILOT_LAB_PORT &&
          process.env.FLOWPILOT_LAB_PORT === process.env.DB_PORT,
      )
      assert.equal(process.env.REDIS_HOST, '127.0.0.1')
      if (live) {
        assert.ok(process.env.DEEPSEEK_API_KEY?.trim(), '缺少 DeepSeek 配置')
        process.env.FLOWPILOT_AI_PROVIDER = 'deepseek'
      } else controlledOnline(t, controlledBatch)
      await withHttp(t, async (ctx) => {
        const { api, token, draft } = await fixture(ctx)
        const document = name === '自定义' ? customPayment() : c.template('recall')
        const flow = await draft(document)
        assert.equal(flow.brief, '')
        const { definition } = document
        if (name === '自定义')
          definition.nodes.find((n) => n.type === 'condition').config.when.rules[0].value =
            15000
        const generated = await generate(
          t,
          { api, token, request: ctx.request },
          flow,
          document,
          count,
        )
        const calls = (await api('/ai/calls')).length
        const set = await api('/rehearsals/sets', {
          workflowId: flow.id,
          sourceDefinition: definition,
          name,
          brief: '',
          requestId: randomUUID(),
          ...generated,
        })
        assert.deepEqual(set.scenes, generated.scenes)
        assert.deepEqual(await ctx.db.query('SELECT id FROM rehearsal_runs'), [])
        const first = await runAll(api, set, definition)
        t.diagnostic(
          JSON.stringify({
            saved: set.scenes.length,
            first: first.summary,
            differences: first.results.flatMap((result) =>
              result.assertions.flatMap((a) => a.differences.map((d) => d.field)),
            ),
            branches: c.rehearsalBranches(first),
          }),
        )
        const changed = structuredClone(definition)
        const node = changed.nodes.find((n) => n.type === 'condition')
        const rule = node.config.when.rules[0]
        // Prefer a question at the precise threshold affected by the change, if generated.
        const questions = first.results.flatMap((result) =>
          result.checks
            .filter((c) => c.status === 'risk')
            .map((question) => ({ result, question })),
        )
        assert.ok(questions.length, '没有可确认的潜在风险')
        const boundary = questions.find(({ result, question }) =>
          result.state.steps.some(
            (step) =>
              step.eventId === question.eventId &&
              step.nodeId === node.id &&
              step.variables[rule.field] === rule.value,
          ),
        )
        const { result, question } = boundary ?? questions[0]
        const { field, eventId, actual } = question
        const reviewed = await api(runs + '/' + first.id + '/reviews', {
          sceneId: result.sceneId,
          eventId,
          field,
          decision: 'accept',
          requestId: randomUUID(),
          version: first.version,
        })
        assert.equal(reviewed.summary.questions, first.summary.questions - 1)
        assert.deepEqual(reviewed.reviews[0].expected, actual)
        assert.equal(rule.operator, 'gt')
        rule.operator = 'gte'
        const again = await runAll(api, set, changed)
        assert.equal(again.priorFullId, first.id)
        const item = again.results.find((r) => r.sceneId === result.sceneId)
        const check = item.checks.find(
          (c) => c.eventId === eventId && c.field === field && c.carried,
        )
        assert.ok(check, '复测应沿用已确认的预期')
        assert.deepEqual(check.wanted, actual)
        const extraCalls = (await api('/ai/calls')).length - calls
        t.diagnostic(
          JSON.stringify({
            confirmed: field,
            atBoundary: !!boundary,
            reviewed: reviewed.summary,
            rerun: again.summary,
            carriedCheck: check.status,
            branches: c.rehearsalBranches(again),
            comparison: item.comparison,
            extraCalls,
          }),
        )
        assert.equal(extraCalls, 0)
        assert.deepEqual(await ctx.db.query('SELECT id FROM executions'), [])
        assert.deepEqual(await ctx.db.query('SELECT * FROM demo_actions'), [])
      })
    },
  )
}
