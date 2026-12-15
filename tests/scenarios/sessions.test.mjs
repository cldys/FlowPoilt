import { test, assert, lab, randomUUID, path, write, database } from './fixture.mjs'

test('SC01 SC02 SC10 · 两个签名访客独立推进、恢复和过期清理', (t) =>
  lab(t, async ({ actor, db, request }) => {
    const a = await actor(),
      b = await actor()
    const cards = await a.api('/scenarios')
    assert.deepEqual(
      cards.map((c) => c.code),
      ['S01', 'S02', 'S03', 'S04', 'S05', 'S06'],
    )
    const key = randomUUID()
    let [s, again] = await Promise.all([a.open('S01', key), a.open('S01', key)])
    assert.equal(s.id, again.id)
    const other = await b.open('S01')
    assert.notEqual(s.id, other.id)
    const first = await a.run(s, 'start')
    s = await a.run(first, 'next')
    assert.equal(
      s.current.state.now - Date.parse(s.seed.sample.initialState.startAt),
      48 * 3600000,
    )
    assert.equal(s.current.state.orders.length, 1)
    assert.deepEqual(await a.read(s), s)
    assert.equal((await b.read(other)).current, null)
    assert.equal((await b.http(path(s))).status, 404)
    assert.equal(
      (await b.http(path(s) + '/runs', { ...write(s), command: { action: 'all' } })).status,
      404,
    )
    assert.equal((await request(path(s), a.cookie + 'x')).status, 404)
    assert.equal(
      (await request('/me', a.cookie.replace('fp_guest=', 'fp_session='))).status,
      401,
    )
    assert.deepEqual(await a.read(s), s)
    await db.query(
      "UPDATE scenario_sessions SET touched=now()-interval '25 hours' WHERE id=$1",
      [s.id],
    )
    assert.equal((await a.http(path(s))).status, 410)
    assert.equal(
      (await a.http(path(s) + '/runs', { ...write(s), command: { action: 'next' } })).status,
      410,
    )
    await database.expireScenes(db)
    assert.deepEqual(
      await db.query('SELECT id FROM simulation_runs WHERE scene_id=$1', [s.id]),
      [],
    )
    assert.notEqual((await a.open('S01')).id, s.id)
    assert.equal((await b.read(other)).id, other.id)
  }))
test('SC03 SC07 · 同轮跨日限领、重复请求、旧版本和重跑隔离', (t) =>
  lab(t, async ({ actor, db, login }) => {
    const a = await actor()
    const initial = await a.open('S03')
    const key = randomUUID()
    const [s, same] = await Promise.all(
      [1, 2].map(() => a.run(initial, 'start', { mode: 'lastTwo' }, key)),
    )
    assert.equal(s.runId, same.runId)
    assert.equal(s.history.length, 1)
    assert.equal(s.current.state.inventory[0].remaining, 9)
    assert.equal(
      (await a.http(path(s) + '/runs', { ...write(initial), command: { action: 'all' } }))
        .status,
      409,
    )
    const pair = await a.run(s, 'next')
    assert.deepEqual(
      pair.current.state.actions.map((x) => x.outcome),
      ['已发放', '已领取'],
    )
    const full = await a.run(pair)
    assert.deepEqual(
      full.current.assertions.flatMap((x) => x.differences),
      [],
    )
    assert.deepEqual(
      full.current.state.actions.filter((x) => x.outcome === '已发放').map((x) => x.userId),
      ['U03', 'U04'],
    )
    assert.equal(full.current.state.inventory[0].remaining, 8)
    assert.equal(full.history.length, 2)
    assert.notEqual(full.runId, pair.runId)
    assert.equal(
      (await db.query('SELECT state FROM simulation_runs WHERE id=$1', [pair.runId]))[0].state
        .inventory[0].remaining,
      9,
    )
    const user = await actor(await login('operator-a'))
    assert.equal((await user.http('/simulations/' + full.runId)).status, 404)
    assert.deepEqual(await db.query('SELECT id FROM workflows'), [])
    assert.deepEqual(await db.query('SELECT * FROM demo_actions'), [])
  }))
