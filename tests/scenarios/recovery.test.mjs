import { test, assert, lab, randomUUID } from './fixture.mjs'
test('W06 W07 SC09 · 整 30 天不触达，超过一秒分群，七天复查', (t) =>
  lab(t, async ({ actor, db }) => {
    const a = await actor()
    let s = await a.run(await a.open('S04'), 'start')
    const state = s.current.state
    assert.deepEqual(
      state.actions.map((x) => [x.userId, x.kind]),
      [
        ['U03', 'sms'],
        ['U04', 'sms'],
      ],
    )
    assert.deepEqual(
      state.steps
        .filter((x) => x.type === 'classify')
        .map((x) => [x.output.category, x.outcome]),
      [
        ['高频', '预置分类'],
        ['低频', '预置分类'],
      ],
    )
    assert.equal(state.steps.filter((x) => x.outcome === '预置文案').length, 2)
    s = await a.run(s, 'next')
    assert.equal(s.current.state.users[1].lastLogin, state.now + 2 * 86400000)
    s = await a.run(s, 'next')
    assert.deepEqual(
      s.current.assertions.map((x) => x.actual.reason),
      ['无需召回', '召回成功', '未召回'],
    )
    assert.deepEqual(
      s.current.assertions.flatMap((x) => x.differences),
      [],
    )
    assert.deepEqual(await db.query('SELECT * FROM ai_calls'), [])
  }))
test('R04 R08 SC07 · 同一轮断点恢复不重发，重试耗尽后手动恢复', (t) =>
  lab(t, async ({ actor, db }) => {
    const a = await actor()
    let s = await a.open('S06')
    for (const mode of ['normal', 'exhaust']) {
      const n = mode === 'normal' ? 1 : 3
      const interrupted = await a.run(s, 'start', { mode })
      const state = interrupted.current.state
      assert.deepEqual(
        state.actions.map((x) => x.kind),
        ['coupon'],
      )
      assert.equal(state.steps.filter((x) => x.error).length, n)
      assert.equal(state.users[0].points, 0)
      assert.equal(state.jobs[0].nodeId, 'points')
      assert.equal(interrupted.current.done, false)
      const key = randomUUID()
      const [recovered, again] = await Promise.all(
        [1, 2].map(() => a.run(interrupted, 'next', {}, key)),
      )
      assert.equal(recovered.runId, interrupted.runId)
      assert.deepEqual(recovered, again)
      const r = recovered.current
      assert.equal(r.state.steps.filter((x) => x.type === 'points').length, n + 1)
      assert.deepEqual(
        r.state.actions.map((x) => x.kind),
        ['coupon', 'points', 'sms'],
      )
      assert.equal(r.state.users[0].points, 100)
      assert.deepEqual(r.assertions[0].differences, [])
      s = recovered
    }
    assert.deepEqual(await db.query('SELECT * FROM demo_actions'), [])
  }))
