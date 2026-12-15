import test from 'node:test'
import assert from 'node:assert/strict'
import { withHttp } from './http-fixture.mjs'
test('身份校验、实时权限、账号停用和退出均在服务端生效', async (t) => {
  await withHttp(t, async ({ db, request, login, base }) => {
    assert.equal((await request('/me')).status, 401)
    assert.equal((await fetch(base + '/auth/login', { method: 'POST' })).status, 403)
    assert.equal(
      (
        await request('/auth/login', '', {
          email: 'operator-a@flowpilot.test',
          password: 'invalid',
        })
      ).status,
      401,
    )
    const token = await login('approver-b')
    const profile = await (await request('/me', token)).json()
    assert.deepEqual(profile.permissions, ['approval:review'])
    assert.equal(profile.password_hash, undefined)
    await db.query('DELETE FROM user_roles WHERE user_id=$1', [profile.id])
    assert.deepEqual((await (await request('/me', token)).json()).permissions, [])
    await db.query('UPDATE users SET active=false WHERE id=$1', [profile.id])
    assert.equal((await request('/me', token)).status, 401)
    const other = await login('operator-a')
    assert.equal((await request('/auth/logout', other, {}, 'POST')).status, 204)
    assert.equal((await request('/me', other)).status, 401)
    assert.equal(
      (await db.query("SELECT id FROM audit_events WHERE action='auth.logout'")).length,
      1,
    )
    const exp = await login('operator-d')
    await db.query("UPDATE auth_sessions SET expires_at=now()-interval '1 minute'")
    assert.equal((await request('/me', exp)).status, 401)
  })
})
