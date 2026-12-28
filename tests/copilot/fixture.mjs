import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import database from '../../packages/database/dist/index.js'
import contracts from '../../packages/contracts/dist/index.js'
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url))
const { Module } = require('@nestjs/common')
const { NestFactory } = require('@nestjs/core')
const { JwtModule } = require('@nestjs/jwt')
const { SessionGuard } = require('./dist/auth')
const { Services } = require('./dist/services')
const { RuntimeController } = require('./dist/runtime')
const { RecordsController } = require('./dist/records')
const { KnowledgeController } = require('./dist/knowledge')
const { CopilotController } = require('./dist/copilot')
const { ApprovalController } = require('./dist/approvals')
const { WorkflowController, ActivityController } = require('./dist/workflows')
const { SimulationsController } = require('./dist/simulations')
export { contracts, database }
export async function lab(t, { clock, modelGateway, retrieval } = {}) {
  // Use only a disposable loopback PostgreSQL instance, no application environment file.
  const port = Number(process.env.FLOWPILOT_LAB_PORT)
  assert.ok(
    Number.isInteger(port) && port > 0 && port <= 65535,
    '请指定临时库端口 FLOWPILOT_LAB_PORT',
  )
  const cfg = { DB_HOST: '127.0.0.1', DB_PORT: port, DB_USER: 'postgres', DB_NAME: 'postgres' }
  const root = await database.createDatabase(cfg).initialize()
  const name = 'lab_' + randomUUID().replaceAll('-', '')
  try {
    await root.query('CREATE DATABASE ' + name)
  } finally {
    await root.destroy()
  }
  const db = database.createDatabase({ ...cfg, DB_NAME: name })
  // Optional database clock for isolated scheduling tests. No process or host time changes.
  if (clock) db.options.extra.options = '-c search_path=public,pg_catalog'
  await db.initialize()
  const browsers = []
  t.after(async () => {
    await Promise.all(browsers.map((browser) => browser.close()))
  })
  t.after(() => db.destroy())
  if (clock) {
    await db.query('CREATE TABLE lab_clock(instant timestamptz NOT NULL)')
    await db.query('INSERT INTO lab_clock VALUES($1)', [clock])
    await db.query(
      'CREATE FUNCTION public.now() RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT instant FROM public.lab_clock $$',
    )
    await db.query(
      'CREATE FUNCTION public.clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$ SELECT instant FROM public.lab_clock $$',
    )
    assert.equal((await db.query('SELECT now() AS ts'))[0].ts.getTime(), Date.parse(clock))
  }
  await db.runMigrations()
  const actors = {}
  const sessions = new Map()
  for (const key of ['operator', 'other', 'admin', 'reviewb', 'reviewc']) {
    const [{ id }] = await db.query(
      "INSERT INTO users(email,display_name,password_hash,active) VALUES($1,$2,'',true) RETURNING id",
      [key + '@example.invalid', key],
    )
    const [session] = await db.query(
      "INSERT INTO auth_sessions(user_id,expires_at) VALUES($1,now()+interval '2 hours') RETURNING id",
      [id],
    )
    sessions.set(id, session.id)
    const role = key.startsWith('review') ? 'approver' : key === 'other' ? 'operator' : key
    await db.query('INSERT INTO user_roles(user_id,role_code) VALUES($1,$2)', [id, role])
    const permissions = await db.query(
      'SELECT permission_code FROM role_permissions WHERE role_code=$1',
      [role],
    )
    actors[key] = {
      id,
      email: key + '@example.invalid',
      displayName: key,
      roles: [role],
      permissions: permissions.map((p) => p.permission_code),
    }
  }
  const services = { connect: async () => db, gateway: modelGateway, retrieval }
  // Test identities and session rows exist only in the disposable lab. No login endpoint or cookies.
  const resolveIdentity = SessionGuard.prototype.resolveSession
  SessionGuard.prototype.resolveSession = async function (req) {
    const profile = actors[req.headers['x-lab-actor'] ?? 'operator']
    const roles = await db.query(
      'SELECT permission_code FROM user_roles JOIN role_permissions USING(role_code) WHERE user_id=$1',
      [profile.id],
    )
    return {
      sessionId: sessions.get(profile.id),
      profile: {
        ...profile,
        permissions: profile.permissions.filter((code) =>
          roles.some((r) => r.permission_code === code),
        ),
      },
    }
  }
  t.after(() => {
    SessionGuard.prototype.resolveSession = resolveIdentity
  })
  class Lab {}
  Module({
    imports: [JwtModule.register({})],
    controllers: [
      WorkflowController,
      ApprovalController,
      ActivityController,
      RuntimeController,
      RecordsController,
      SimulationsController,
      CopilotController,
      KnowledgeController,
    ],
    providers: [{ provide: Services, useValue: services }, SessionGuard],
  })(Lab)
  const app = await NestFactory.create(Lab, { logger: false, abortOnError: false })
  app.setGlobalPrefix('api')
  app.useBodyParser('json', { limit: '2mb' })
  app.use('/api/me', (req, res) => res.json(actors[req.headers['x-lab-actor'] ?? 'operator']))
  app.use('/api/auth/activity', (_req, res) => res.status(204).end())
  app.useStaticAssets(resolve('apps/web/dist'))
  await app.listen(0, '127.0.0.1')
  t.after(() => app.close())
  const url = await app.getUrl()
  const http = (path, body, actor = 'operator', method = body ? 'POST' : 'GET') =>
    fetch(url + '/api/' + path, {
      method,
      headers: {
        ...(body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
        'X-Lab-Actor': actor,
        'X-FlowPilot': 'web',
      },
      body: body instanceof FormData ? body : body && JSON.stringify(body),
    })
  async function api(...args) {
    const res = await http(...args)
    assert.ok(res.ok, args[0] + ' ' + res.status)
    return res.json()
  }
  const draft = (document = contracts.template('reward'), brief = '') =>
    api('workflows', { title: '满额礼', document, brief })
  async function ask(session, input, actor) {
    const res = await http('ai/sessions/' + session.id + '/messages', input, actor)
    assert.equal(res.status, 200)
    return (await res.text())
      .trim()
      .split('\n\n')
      .map((x) => JSON.parse(x.slice(6)))
  }
  async function browser(id, actor = 'operator', route) {
    const instance = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
    browsers.push(instance)
    const page = await instance.newPage({
      extraHTTPHeaders: { 'X-Lab-Actor': actor },
      viewport: { width: 1440, height: 900 },
    })
    page.setDefaultTimeout(10000)
    await page.route('**/*', (route) =>
      route
        .request()
        .url()
        .startsWith(url + '/')
        ? route.continue()
        : route.abort(),
    )
    await page.goto(url + '/#/' + (route ?? 'workflows/' + id))
    if (route === undefined)
      await page.getByRole('button', { name: '编排助手', exact: true }).click()
    return page
  }
  async function gateway(reply) {
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const buf of req) body += buf
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const frame = (data) => res.write('data: ' + JSON.stringify(data) + '\n\n')
      await reply(JSON.parse(body), frame, res, req.headers['x-request-id'])
      if (!res.writableEnded) res.end('data: [DONE]\n\n')
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    t.after(() => {
      server.closeAllConnections()
      server.close()
    })
    services.gateway = { port: server.address().port, model: 'lab-fixed' }
    return services.gateway
  }
  // Seed legacy documents outside the upload API, including local and private fixtures.
  async function seedKnowledge({ title, body, visibility = 'public', cloud = false }) {
    const [doc] = await db.query(
      'INSERT INTO knowledge_docs(owner_id,title,body,visibility,cloud) VALUES($1,$2,$3,$4,$5) RETURNING *',
      [actors.admin.id, title, body, visibility, cloud],
    )
    return doc
  }
  return { db, actors, http, api, draft, ask, browser, gateway, seedKnowledge }
}
export async function send(page, text) {
  await page.getByLabel('给助手的指令').fill(text)
  await page.getByRole('button', { name: '发送', exact: true }).click()
}

export function modelReplies(gateway, ...replies) {
  return gateway((_, frame) => {
    const reply = replies.shift()
    if (typeof reply === 'string') {
      frame({ choices: [{ delta: { content: reply }, finish_reason: 'stop' }] })
      return
    }
    const args = JSON.stringify({ edit: reply })
    const delta = { tool_calls: [{ index: 0, function: { name: 'propose', arguments: args } }] }
    frame({ choices: [{ delta, finish_reason: 'tool_calls' }] })
  })
}

export const rewardFindings = [
  { nodeId: 'condition', field: 'operator' },
  { nodeId: 'coupon', field: 'limit' },
]

export const raiseThreshold = {
  kind: 'configure',
  updates: [
    { nodeId: 'condition', field: 'when.rules.1.value', value: 15000, reason: '调整实付门槛' },
  ],
}
