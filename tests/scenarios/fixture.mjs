import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { withHttp } from '../http-fixture.mjs'
import database from '../../packages/database/dist/index.js'
export { test, assert, randomUUID, database }
export const path = (s) => '/scenario-sessions/' + s.id
export const write = (s) => ({
  key: randomUUID(),
  generation: s.generation,
  revision: s.revision,
  runId: s.runId,
})
export async function lab(t, work, assets) {
  return withHttp(
    t,
    async (env) => {
      const { request } = env
      async function actor(cookie) {
        if (!cookie) {
          const raw = await request('/scenarios')
          assert.equal(raw.status, 200)
          const header = raw.headers.get('set-cookie')
          assert.match(header, /HttpOnly/i)
          assert.match(header, /SameSite=Strict/i)
          cookie = header.split(';')[0]
        }
        const http = (route, body) => request(route, cookie, body)
        async function api(...args) {
          const res = await http(...args)
          assert.ok(res.ok, args[0] + ' ' + res.status)
          return res.json()
        }
        const open = (code, key = randomUUID()) =>
          api('/scenarios/' + code + '/sessions', { version: 1, key })
        const read = (s) => api(path(s))
        const run = (s, action = 'all', extra = {}, key = randomUUID()) =>
          api(path(s) + '/runs', { ...write(s), key, command: { action, ...extra } })
        return { api, http, cookie, open, read, run }
      }
      return work({ ...env, actor })
    },
    assets,
  )
}
