import { test, assert, lab, randomUUID, path, write } from './fixture.mjs'
test('访客限额仅计新副本，换身份不绕过，拒绝不留空行，登录用户可继续', (t) =>
  lab(t, async ({ actor, db, login, base }) => {
    const a = await actor()
    const s = await a.open('S05')
    for (let i = 0; i < 15; i++) assert.equal((await a.open('S05')).id, s.id)
    for (let i = 0; i < 11; i++) await (await actor()).open('S05')
    const denied = await fetch(base + '/scenarios/S05/sessions', {
      method: 'POST',
      headers: {
        'X-FlowPilot': 'web',
        'Content-Type': 'application/json',
        'X-Real-IP': '127.0.0.99',
      },
      body: JSON.stringify({ version: 1, key: randomUUID() }),
    })
    assert.equal(denied.status, 429)
    assert.equal((await db.query('SELECT count(*)::int AS n FROM scenario_sessions'))[0].n, 12)
    assert.equal((await a.open('S05')).id, s.id)
    await (await actor(await login('operator-a'))).open('S05')
  }))
test('四个运行槽占满时返回 429，幂等回执和读操作不占槽，释放后可以重试', (t) =>
  lab(t, async ({ actor, db }) => {
    const a = await actor()
    const s = await a.open('S05')
    const first = { ...write(s), command: { action: 'all' } }
    const route = path(s) + '/runs'
    const done = await a.api(route, first)
    const next = { ...write(done), command: { action: 'all' } }
    await db.transaction(async (tx) => {
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtext('flowpilot:scene-run'),i) FROM generate_series(0,3) i",
      )
      assert.equal((await a.http(route, next)).status, 429)
      assert.deepEqual(await a.api(route, first), done)
      assert.deepEqual(await a.read(s), done)
    })
    assert.equal((await a.api(route, next)).history.length, 2)
  }))
