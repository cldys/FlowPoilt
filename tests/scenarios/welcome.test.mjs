import { test, assert, lab } from './fixture.mjs'
test('W01–W04 · 到期才查单、已付赠分、未付提醒、跨日定时发送', (t) =>
  lab(t, async ({ actor }) => {
    const a = await actor()
    let s = await a.run(await a.open('S01'), 'start')
    s = await a.run(s, 'next')
    s = await a.run(s, 'next')
    const start = Date.parse(s.seed.sample.initialState.startAt)
    assert.equal(s.current.state.now - start, 72 * 3600000 - 1000)
    assert.deepEqual(
      s.current.state.actions.map((a) => a.kind),
      ['coupon', 'coupon'],
    )
    assert.ok(!s.current.state.steps.some((t) => t.type === 'orders'))
    s = await a.run(s, 'next')
    assert.deepEqual(
      s.current.assertions.flatMap((a) => a.differences),
      [],
    )
    assert.deepEqual(
      s.current.state.steps.filter((t) => t.type === 'orders').map((t) => t.at - start),
      [259200000, 259200000],
    )
    const later = await a.run(s, 'tomorrow')
    assert.deepEqual(later.current.state.actions, s.current.state.actions)
    assert.equal(later.current.state.now - start, 96 * 3600000)
    const scheduled = await a.run(later, 'start', { mode: 'scheduled' })
    assert.equal(scheduled.current.state.now - start, 86399000)
    assert.equal(scheduled.current.state.actions.length, 0)
    const end = await a.run(scheduled, 'next')
    assert.deepEqual(
      end.current.state.actions.map((a) => [a.kind, a.at - start]),
      [['sms', 86400000]],
    )
    assert.deepEqual(end.draft, s.seed.original)
  }))
test('W05 · 手选会员、调整等级后独立逐人比对、重跑保留修改', (t) =>
  lab(t, async ({ actor }) => {
    const a = await actor(),
      s = await a.open('S02')
    const first = await a.run(s, 'levels', { users: ['U02', 'U03', 'U04', 'U05'], cutoff: 3 })
    assert.deepEqual(
      first.current.state.actions.map((x) => x.amountFen),
      [1000, 5000, 5000, 10000],
    )
    const bad = await a.run(first, 'levels', { users: ['U03'], cutoff: 4 })
    assert.equal(bad.current.assertions.length, 1)
    assert.equal(bad.current.assertions[0].differences[0].field, 'couponsFen')
    const full = await a.run(bad)
    assert.deepEqual(
      full.current.state.actions.map((x) => x.amountFen),
      [1000, 1000, 5000, 10000],
    )
    assert.deepEqual(full.seed, s.seed)
  }))
