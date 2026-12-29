// Standalone acceptance against a new stack, never the development or interactive database.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright'
import { workspaceDemo } from './workspace-demo.mjs'
import contracts from '../packages/contracts/dist/index.js'
import sample from '../fixtures/five-orders.json' with { type: 'json' }

const project = 'fpcheck' + randomUUID().replaceAll('-', '')
const origin = 'http://127.0.0.1:58180'
function compose(args, input) {
  return execFileSync(
    'docker',
    [
      'compose',
      '--env-file',
      '/dev/null',
      '-p',
      project,
      '-f',
      'delivery/compose.yaml',
      ...args.split(' '),
    ],
    {
      input,
      env: { ...process.env, FLOWPILOT_PORTFOLIO_PORT: '58180' },
      stdio: ['pipe', 'pipe', 'inherit'],
      maxBuffer: 32 * 1024 * 1024,
    },
  )
}
const sql = (db, query) =>
  compose('exec -T db psql -X -qAt -U postgres -v ON_ERROR_STOP=1 -d ' + db, query)
    .toString()
    .trim()
const main = 'flowpilot_portfolio'
// Compare every saved input, result and snapshot before and after recovery.
function history(db) {
  return JSON.parse(
    sql(
      db,
      `SELECT jsonb_build_object(
      'sets', (SELECT jsonb_agg(s ORDER BY created_at, id) FROM rehearsal_sets s),
      'runs', (SELECT jsonb_agg(r ORDER BY created_at, id) FROM rehearsal_runs r),
      'reviews', (SELECT jsonb_agg(v ORDER BY id) FROM rehearsal_reviews v),
      'legacy', (SELECT jsonb_agg(l ORDER BY created_at, id) FROM simulation_runs l)
    )`,
    ),
  )
}
const password = randomUUID()
let cookie = ''
async function api(path, body, stream = false) {
  const r = await fetch(origin + '/api' + path, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: {
      Connection: 'close',
      'X-FlowPilot': 'web',
      'Content-Type': 'application/json',
      cookie,
    },
    body: JSON.stringify(body),
  })
  assert(r.ok, path + ' ' + r.status)
  if (path === '/auth/login') cookie = r.headers.get('set-cookie').split(';')[0]
  if (stream) {
    assert.match(r.headers.get('content-type'), /event-stream/)
    return r.text()
  }
  return r.json()
}
async function login() {
  assert.deepEqual((await api('/health')).checks, { worker: true, postgres: true, redis: true })
  cookie = ''
  await api('/auth/login', { email: 'operator-a@flowpilot.test', password })
}
async function verifyWorkspace() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
  })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
    page.setDefaultTimeout(8000)
    await workspaceDemo(page, origin, password)
  } finally {
    await browser.close()
  }
}
// Use a separate workflow without preset expectations so the operator decision
// is persisted independently from the two manually asserted demo runs.
async function verifyDecision(flow) {
  const workflowId = flow.id
  const definition = flow.document.definition
  const startAt = '2026-12-16T10:00:00+08:00'
  const name = '确认会员满额发券'
  const sceneId = 'boundary'
  const eventId = 'purchase'
  const set = await api('/rehearsals/sets', {
    workflowId,
    requestId: randomUUID(),
    sourceDefinition: definition,
    name,
    brief: '',
    scenes: [
      {
        id: sceneId,
        name,
        purpose: '核对恰好满额时的业务意图',
        origin: '手工',
        angles: ['金额边界'],
        sample: {
          name,
          initialState: { startAt, openingStock: 1, users: [{ userId: 'A', isMember: true }] },
          events: [
            {
              type: 'order.paid',
              userId: 'A',
              orderId: 'O1',
              eventId,
              occurredAt: startAt,
              paidAmountFen: 10000,
            },
          ],
        },
      },
    ],
  })
  const run = await api('/rehearsals/runs', {
    workflowId,
    requestId: randomUUID(),
    setVersionId: set.id,
    definitionSnapshot: definition,
    sceneIds: [sceneId],
  })
  assert.equal(run.summary.risk, 1)
  const reviewed = await api('/rehearsals/runs/' + run.id + '/reviews', {
    requestId: randomUUID(),
    version: run.version,
    sceneId,
    eventId,
    field: 'couponsFen',
    decision: 'accept',
  })
  assert.equal(reviewed.summary.passed, 1)
  assert.equal(reviewed.summary.questions, 0)
  assert.equal(reviewed.reviews.length, 1)
  assert.deepEqual(reviewed.reviews[0].expected, [2000])
  return reviewed
}
try {
  compose('up --build --wait --wait-timeout 150')
  assert.equal(sql(main, 'SELECT count(*) FROM users'), '0')
  assert.equal(
    sql(main, "SELECT count(*) FROM pg_tables WHERE tablespace='portfolio_docs'"),
    '2',
  )
  for (let i = 0; i < 2; i++) compose('exec -T api node delivery/boot.cjs seed', password)
  assert.equal(sql(main, 'SELECT count(*) FROM users'), '5')
  await verifyWorkspace()
  await login()
  const flow = await api('/workflows', {
    title: '作品复测 A',
    brief: '',
    document: contracts.template('reward'),
  })
  const workflowId = flow.id
  const { state, id: legacyId } = await api('/simulations', {
    workflowId,
    name: '五笔订单',
    definitionSnapshot: flow.document.definition,
    initialState: {
      users: sample.users,
      openingStock: 10,
      startAt: sample.events[0].occurredAt,
    },
    events: sample.events,
    command: { mode: 'all' },
  })
  assert.deepEqual(
    state.actions.filter((a) => a.outcome === '已发放').map((a) => a.userId),
    ['U03', 'U04'],
  )
  const session = await api('/ai/sessions', { workflowId })
  assert.equal(session.available, false)
  const offline = await api(
    '/ai/sessions/' + session.id + '/messages',
    { source: 'model', revision: 1, document: flow.document, instruction: '检查当前流程' },
    true,
  )
  const reply = JSON.parse(offline.trim().split('\n\n').at(-1).slice('data: '.length))
  assert.equal(reply.type, 'error')
  assert.match(reply.text, /模型未启用.*画布未修改/)
  assert.deepEqual(await api('/workflows/' + workflowId), flow)
  assert.equal(sql(main, 'SELECT count(*) FROM ai_calls'), '0')
  assert.equal(sql(main, 'SELECT count(*) FROM demo_actions'), '0')
  const demo = history(main)
  assert.ok(demo.legacy.some((r) => r.id === legacyId && r.state.done))
  assert.equal(demo.sets.length, 2)
  const set = demo.sets.find((s) => s.version === 2)
  const original = demo.sets.find((s) => s.version === 1)
  assert.equal(original.scenes[0].sample.expected, undefined)
  assert.deepEqual(original.scenes[1], set.scenes[1])
  assert.equal(set.brief, '')
  assert.equal(set.scenes.length, 2)
  assert.deepEqual(
    set.scenes.map((s) => s.origin),
    ['演示历史 · 人工调整', '演示历史'],
  )
  assert.ok(set.scenes.every((s) => s.expectationSource === undefined))
  assert.deepEqual(
    set.scenes.map((s) => s.sample.expected.map((e) => e.couponsFen)),
    [[[2000]], [[2000], []]],
  )
  assert.deepEqual(
    demo.runs.map((r) => r.summary.failed),
    [2, 0],
  )
  for (const run of demo.runs) {
    assert.equal(run.set_version_id, set.id)
    assert.equal(run.scope, 'full')
    assert.equal(run.completed, set.scenes.length)
    assert.equal(run.failed + run.observed, 0)
    assert.equal(run.done, true)
  }
  console.log(
    'X07 · 离线复用历史场景、编辑预期、整组复测、首轮回放、旧仿真兼容、零模型调用和权益写入',
  )
  const reviewed = await verifyDecision(flow)
  const before = history(main)
  assert.deepEqual(
    before.reviews.map((v) => v.entry),
    reviewed.reviews,
  )
  assert.equal(sql(main, 'SELECT count(*) FROM ai_calls'), '0')
  assert.equal(sql(main, 'SELECT count(*) FROM demo_actions'), '0')
  const { id } = await api('/events', { workflowId, revision: 1, ...sample.events[2] })
  const route = '/executions/' + id
  const stream = await api(route + '/events', undefined, true)
  assert.match(stream, /event: complete/)
  const first = await api(route)
  assert.equal(first.status, 'SUCCEEDED')
  assert.equal(first.issued, 1)
  assert.equal(first.actions.length, 1)
  assert.equal(first.actions[0].amount, 2000)
  compose('stop')
  compose('up --wait --wait-timeout 150')
  await login()
  await sleep(3500)
  assert.deepEqual(await api(route), first)
  assert.deepEqual(history(main), before)
  assert.deepEqual((await api('/rehearsals/runs/' + reviewed.id)).reviews, reviewed.reviews)
  const check = "SELECT count(*) FROM demo_actions WHERE kind='coupon' AND outcome='已发放'"
  assert.equal(sql(main, check), '1')
  const dump = compose('exec -T db pg_dump -U postgres --no-tablespaces --no-owner ' + main)
  sql(main, 'CREATE DATABASE fp_restore')
  sql('fp_restore', dump)
  assert.equal(sql('fp_restore', check), '1')
  assert.equal(
    sql('fp_restore', "SELECT status FROM executions WHERE id='" + id + "'"),
    'SUCCEEDED',
  )
  assert.deepEqual(history('fp_restore'), before)
  console.log(
    'X08 · 重启与恢复后核对场景版本、预演结果、运营确认和旧仿真，O03 仍仅发 1 张券',
    id,
  )
} finally {
  compose('down -v')
}
