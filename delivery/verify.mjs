// Standalone acceptance against a new stack, never the development or interactive database.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright'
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
async function guest() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
  })
  try {
    const p = await browser.newPage()
    p.setDefaultTimeout(8000)
    const click = (name) => p.getByRole('button', { name, exact: true }).click()
    await p.goto(origin)
    await click('体验 AI 纠错')
    await click('运行五笔订单')
    await p.getByText('预置修复建议 · 未调用模型').waitFor()
    await click('确认应用建议')
    await p.getByText(/副本已修改/).waitFor()
    await click('重新运行五笔订单')
    await p.getByText('5 / 5', { exact: true }).waitFor()
    await click('只读回放')
    await p.getByText('第 1 轮 · 只读回放').waitFor()
    await p.locator('.scPlayer').waitFor()
    assert.equal(await p.locator('.scRow[data-error=true]').count(), 2)
    await click('播放时间线')
    await p.getByText(/^2 \/ \d+ 步$/).waitFor()
  } finally {
    await browser.close()
  }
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
  await guest()
  await login()
  const flow = await api('/workflows', {
    title: '作品复测 A',
    brief: '',
    document: contracts.template('reward'),
  })
  const workflowId = flow.id
  const { state } = await api('/simulations', {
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
  assert.match(
    await api(
      '/ai/sessions/' + session.id + '/messages',
      { source: 'model', revision: 1, document: flow.document, instruction: '检查当前流程' },
      true,
    ),
    /画布未修改。请检查模型连接/,
  )
  assert.deepEqual(await api('/workflows/' + workflowId), flow)
  assert.equal(sql(main, 'SELECT count(*) FROM ai_calls'), '0')
  assert.equal(sql(main, 'SELECT count(*) FROM demo_actions'), '0')
  console.log('X07 · 访客预置建议与历史回放、A 仿真、模型离线、草稿一致、零调用')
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
  assert.equal(sql('fp_restore', 'SELECT count(*) FROM simulation_runs'), '3')
  console.log('X08 · 5 个账号，O03 重启前后及恢复库各 1 张券，历史完整', id)
} finally {
  compose('down -v')
}
