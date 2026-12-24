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
    assert.equal((await request('/auth/activity', token, {})).status, 401)
    const other = await login('operator-a')
    const [logout, activity] = await Promise.all([
      request('/auth/logout', other, {}),
      request('/auth/activity', other, {}),
    ])
    assert.equal(logout.status, 204)
    assert.ok([204, 401].includes(activity.status))
    if (activity.status === 204) {
      const renewed = activity.headers.get('set-cookie').split(';')[0]
      assert.equal((await request('/me', renewed)).status, 401)
    }
    assert.equal((await request('/me', other)).status, 401)
    assert.equal((await request('/auth/activity', other, {})).status, 401)
    assert.equal(
      (await db.query("SELECT id FROM audit_events WHERE action='auth.logout'")).length,
      1,
    )
    const exp = await login('operator-d')
    await db.query("UPDATE auth_sessions SET expires_at=now()-interval '1 minute'")
    assert.equal((await request('/me', exp)).status, 401)
    assert.equal((await request('/auth/activity', exp, {})).status, 401)
  })
})

test('两小时空闲期只由有效活动更新，持续工作超过八小时仍能续期', async (t) => {
  await withHttp(t, async ({ db, cfg, request, base, login }) => {
    const sessionCookie = (response) => {
      const header = response.headers.get('set-cookie') ?? ''
      assert.ok(header.includes('Max-Age=7200'), '登录和续期均应设置两小时 Cookie')
      assert.ok(header.includes('HttpOnly') && header.includes('SameSite=Strict'))
      return header.split(';')[0]
    }
    const signedIn = await request('/auth/login', '', {
      email: 'operator-a@flowpilot.test',
      password: cfg.DEMO_PASSWORD,
    })
    assert.equal(signedIn.status, 200)
    let cookie = sessionCookie(signedIn)
    const [session] = await db.query('SELECT id,expires_at FROM auth_sessions')
    const remaining = async () => {
      const [row] = await db.query(
        'SELECT extract(epoch FROM expires_at - now())::int AS seconds FROM auth_sessions WHERE id=$1',
        [session.id],
      )
      return row.seconds
    }
    assert.ok(Math.abs((await remaining()) - 7200) < 5)
    assert.equal((await request('/auth/activity', '', {})).status, 401)
    assert.equal((await fetch(base + '/auth/activity', { method: 'POST' })).status, 403)
    await login('operator-d')
    const otherExpiry = async () =>
      await db.query('SELECT expires_at FROM auth_sessions WHERE id<>$1', [session.id])
    const before = await otherExpiry()

    // 模拟五段各 110 分钟的工作。只推进本进程凭证时钟和隔离库中本会话的剩余时间。
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
    for (let i = 0; i < 5; i++) {
      t.mock.timers.tick(110 * 60_000)
      await db.query(
        "UPDATE auth_sessions SET expires_at=expires_at-interval '110 minutes' WHERE id=$1",
        [session.id],
      )
      for (const path of ['/me', '/workflows?includeStatus=1']) {
        const check = await request(path, cookie)
        assert.equal(check.status, 200)
        assert.equal(check.headers.get('set-cookie'), null)
      }
      assert.ok(Math.abs((await remaining()) - 600) < 5)
      const activity = await request('/auth/activity', cookie, {})
      assert.equal(activity.status, 204)
      cookie = sessionCookie(activity)
      assert.ok(Math.abs((await remaining()) - 7200) < 5)
    }
    assert.deepEqual(await otherExpiry(), before)
    assert.equal((await request('/me', cookie)).status, 200)
    t.mock.timers.tick(120 * 60_000)
    assert.equal((await request('/auth/activity', cookie, {})).status, 401)
    assert.equal((await request('/me', cookie)).status, 401)
  })
})
