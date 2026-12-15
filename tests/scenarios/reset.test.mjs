import { test, assert, lab, path, write } from './fixture.mjs'
import { browserLab } from './browser.mjs'
test('SC02 SC04 · 过期唤醒、重复投递、旧预审回复不能跨代次写入', (t) =>
  lab(t, async ({ actor, db }) => {
    const a = await actor(),
      b = await actor()
    const other = await a.run(await a.open('S02'))
    for (const [code, suffix, body] of [
      ['S01', '/runs', { command: { action: 'next' } }],
      ['S03', '/runs', { command: { action: 'repeat', eventId: 'E-O03' } }],
      ['S05', '/reward', { decision: { kind: 'accept' } }],
      ['S06', '/runs', { command: { action: 'next' } }],
    ]) {
      const old = await a.run(await a.open(code), code === 'S03' ? 'all' : 'start')
      const url = path(old) + '/reset'
      const request = { ...write(old), confirm: true }
      assert.equal((await b.http(url, request)).status, 404)
      assert.equal((await a.http(url, { ...request, confirm: false })).status, 400)
      assert.deepEqual(await a.read(old), old)
      const restored = await a.api(url, request)
      assert.equal(restored.generation, old.generation + 1)
      assert.deepEqual(await a.api(url, request), restored)
      assert.equal(restored.current, null)
      assert.deepEqual(restored.draft, old.seed.original)
      assert.deepEqual(restored.history, [])
      assert.equal((await a.http(path(old) + suffix, { ...write(old), ...body })).status, 409)
      assert.deepEqual(await a.read(old), restored)
      assert.deepEqual(
        await db.query('SELECT id FROM simulation_runs WHERE id=$1', [old.runId]),
        [],
      )
    }
    assert.deepEqual(await a.read(other), other)
  }))
test('浏览器 · 重置先确认、取消保留第 48 小时，确认后从起点恢复', (t) =>
  browserLab(t, async ({ click, visible, enter }) => {
    await enter('S01')
    await click('注册并发券')
    await click('第 48 小时支付')
    await visible('2 / 4')
    await click('重置当前场景')
    await click('取消')
    await visible('2 / 4')
    await click('重置当前场景')
    await click('确认重置')
    await visible('0 / 4')
    await visible('10 张')
  }))
