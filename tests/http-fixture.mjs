import { setTimeout as wait } from 'node:timers/promises'
import { isolatedDb } from './isolated-db.mjs'
import database from '../packages/database/dist/index.js'
import bootstrap from '../apps/api/dist/bootstrap.js'
import assert from 'node:assert/strict'

export async function withHttp(t, run, assets) {
  const { db, cfg } = await isolatedDb(t)
  const before = { ...process.env }
  Object.assign(process.env, cfg)
  await db.runMigrations()
  await database.seedDemo(db, cfg)
  const app = await bootstrap.createApp()
  try {
    if (assets) app.useStaticAssets(assets)
    await app.listen(0, '127.0.0.1')
    const base = (await app.getUrl()) + '/api'
    async function request(path, cookie = '', data, method = data ? 'POST' : 'GET') {
      return fetch(base + path, {
        method,
        headers: { 'X-FlowPilot': 'web', 'content-type': 'application/json', cookie },
        body: data ? JSON.stringify(data) : undefined,
      })
    }
    for (let i = 0; i < 30; i++) {
      if ((await (await request('/health')).json()).checks.redis) break
      await wait(100)
    }
    async function login(account) {
      const res = await request('/auth/login', '', {
        email: account + '@flowpilot.test',
        password: cfg.DEMO_PASSWORD,
      })
      assert.equal(res.status, 200)
      const header = res.headers.get('set-cookie')
      assert.match(header, /HttpOnly/i)
      assert.match(header, /SameSite=Strict/i)
      return header.split(';')[0]
    }
    await run({ db, request, login, base, cfg })
  } finally {
    await app.close()
    for (const k of Object.keys(cfg))
      if (before[k] === undefined) delete process.env[k]
      else process.env[k] = before[k]
  }
}
