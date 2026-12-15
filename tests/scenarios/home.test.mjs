import { test, assert } from './fixture.mjs'
import { browserLab } from './browser.mjs'
test('SC01 SC10 SC11 · 匿名首屏、移动端和第 48 小时恢复', (t) =>
  browserLab(t, async ({ p, click, enter, visible, db }) => {
    assert.equal(await p.locator('.scTile').count(), 6)
    if (process.env.FLOWPILOT_SCENE_CAPTURE)
      await p.screenshot({ path: '/private/tmp/fp-seven-home.png', fullPage: true })
    await p.setViewportSize({ width: 390, height: 844 })
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await enter('S01')
    await click('注册并发券')
    await click('第 48 小时支付')
    await visible('2 / 4')
    await p.reload()
    await visible('2 / 4')
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await db.query("UPDATE scenario_sessions SET touched=now()-interval '25 hours'")
    await p.reload()
    await click('返回全部场景')
    await enter('S01')
    await visible('0 / 4')
  }))
