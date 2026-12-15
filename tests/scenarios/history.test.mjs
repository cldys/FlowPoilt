import { test, assert, lab, path, write } from './fixture.mjs'
import { browserLab } from './browser.mjs'
test('SC12 · 快照按身份、会话、代次、运行编号隔离，历史读取不修改任何记录', (t) =>
  lab(t, async ({ actor, db }) => {
    const a = await actor(),
      b = await actor()
    const first = await a.run(await a.open('S05'))
    const current = await a.run(
      await a.api(path(first) + '/reward', { ...write(first), decision: { kind: 'accept' } }),
    )
    const other = await a.open('S03')
    const route = (s) => path(s) + '/runs/' + first.runId
    const snapshot = () =>
      Promise.all(
        [
          'scenario_sessions',
          'simulation_runs',
          'scenario_receipts',
          'demo_inventory',
          'demo_actions',
          'ai_calls',
        ].map((tbl) => db.query('SELECT * FROM ' + tbl + ' t ORDER BY to_jsonb(t)')),
      )
    const before = await snapshot()
    const history = await a.api(route(current))
    assert.deepEqual(history, first.current)
    assert.equal(history.assertions.filter((x) => x.differences.length).length, 2)
    assert.equal((await b.http(route(current))).status, 404)
    assert.equal((await a.http(route(other))).status, 404)
    assert.deepEqual(await snapshot(), before)
    assert.deepEqual(await a.read(current), current)
    const reset = await a.api(path(current) + '/reset', { ...write(current), confirm: true })
    assert.equal((await a.http(route(reset))).status, 404)
  }))
test('SC11 SC12 · 逐个打开六场景、定位偏差、播放旧时间线、返回正确版本', (t) =>
  browserLab(t, async ({ p, enter, visible, click }) => {
    for (const code of ['S01', 'S02', 'S03', 'S04', 'S06', 'S05']) {
      await enter(code)
      await visible('完成条件')
      await p.locator('.scNode').first().waitFor()
      if (code === 'S02') await click('运行所选 4 人')
      else if (code === 'S05') await click('运行五笔订单')
      else await click('一键运行全部')
      await visible('逐项核对')
      await p.locator('.scPlayer').waitFor()
      const score = {
        S01: '2 / 2',
        S02: '4 / 4',
        S03: '5 / 5',
        S04: '3 / 3',
        S05: '3 / 5',
        S06: '1 / 1',
      }
      await p.locator('.scStats').getByText(score[code], { exact: true }).waitFor()
      if (code !== 'S05') await click('全部场景')
    }
    const row = (id) => p.locator('.scRow').filter({ hasText: id }).click()
    await row('O03')
    await visible('条件判断 · condition')
    assert.match(await p.locator('.scFocus').innerText(), /> ¥100/)
    await row('O05')
    await visible('发放优惠券 · coupon')
    assert.match(await p.locator('.scFocus').innerText(), /每日一次/)
    if (process.env.FLOWPILOT_SCENE_CAPTURE)
      await p.screenshot({ path: '/private/tmp/fp-seven-report.png', fullPage: true })
    await p.setViewportSize({ width: 390, height: 844 })
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await p.setViewportSize({ width: 1360, height: 900 })
    await visible('1 / 3')
    await click('确认应用建议')
    await visible('2 / 3')
    await click('重新运行五笔订单')
    await visible('5 / 5')
    await visible('3 / 3')
    await click('只读回放')
    await visible('第 1 轮 · 只读回放')
    await visible('逐项核对')
    assert.equal(await p.locator('.scRow[data-error=true]').count(), 2)
    assert.equal(await p.getByText('重置当前场景').count(), 0)
    const posts = []
    p.on('request', (r) => {
      if (r.method() === 'POST') posts.push(r.url())
    })
    await click('播放时间线')
    await p.getByText(/^2 \/ \d+ 步$/).waitFor()
    await click('停止回放')
    await row('O05')
    assert.match(await p.locator('.scFocus').innerText(), /每日一次/)
    await click('返回当前副本')
    await visible('5 / 5')
    await row('O05')
    assert.match(await p.locator('.scFocus').innerText(), /活动限一次/)
    assert.deepEqual(posts, [])
  }))
test('SC11 · 修改新人积分和召回边界后仍按原始样本判分，恢复后通过', (t) =>
  lab(t, async ({ actor }) => {
    const a = await actor()
    for (const code of ['S01', 'S04']) {
      const s = await a.open(code)
      const bad = await a.run(s, 'variant', { alternate: true })
      assert.deepEqual(bad.current.expected, s.seed.sample.expected)
      assert.deepEqual(
        bad.current.assertions.filter((x) => x.differences.length).map((x) => x.actual.userId),
        ['U02'],
      )
      const again = await a.run(bad)
      assert.deepEqual(again.current.assertions, bad.current.assertions)
      const good = await a.run(again, 'variant', { alternate: false })
      assert.deepEqual(
        good.current.assertions.flatMap((x) => x.differences),
        [],
      )
      assert.deepEqual(good.draft, s.draft)
    }
  }))
