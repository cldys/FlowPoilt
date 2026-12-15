import { test, assert, lab, path, write } from './fixture.mjs'
import { browserLab } from './browser.mjs'
test('SC06 SC09 B01–B05 · 拒绝、确认与手工修复，五笔预期独立', (t) =>
  lab(t, async ({ actor, db }) => {
    const a = await actor()
    const edit = (s, kind, data = {}) =>
      a.api(path(s) + '/reward', { ...write(s), decision: { kind, ...data } })
    const start = await a.open('S05')
    const first = await a.run(start)
    const misses = (s) =>
      s.current.assertions.filter((x) => x.differences.length).map((x) => x.actual.orderId)
    assert.deepEqual(misses(first), ['O03', 'O05'])
    assert.deepEqual(
      first.correction.map((c) => c.nodeId),
      ['condition', 'coupon'],
    )
    const refused = await edit(first, 'reject')
    assert.deepEqual(refused.draft, first.draft)
    const accepted = await edit(refused, 'accept')
    assert.deepEqual(accepted.current, first.current)
    assert.deepEqual(accepted.draft, (await a.open('S03')).draft)
    const fixed = await a.run(accepted)
    assert.deepEqual(misses(fixed), [])
    assert.deepEqual(fixed.current.expected, first.current.expected)
    assert.deepEqual(
      fixed.current.state.actions.map((x) => [x.userId, x.outcome]),
      [
        ['U03', '已发放'],
        ['U04', '已发放'],
        ['U04', '已领取'],
      ],
    )
    const manual = await edit(fixed, 'manual', { operator: 'gt', limit: 'campaign' })
    assert.deepEqual(misses(await a.run(manual)), ['O03'])
    assert.deepEqual(await db.query('SELECT * FROM ai_calls'), [])
  }))
test('R01 · 同一支付重复投递两次，保留原收据和库存', (t) =>
  lab(t, async ({ actor }) => {
    const a = await actor()
    const full = await a.run(await a.open('S03'))
    const repeat = (s) => a.run(s, 'repeat', { eventId: 'E-O03' })
    const after = await repeat(await repeat(full))
    assert.equal(after.current.meta.duplicateCount, 2)
    assert.deepEqual(after.current.state, full.current.state)
  }))
test('S05 浏览器 · 拒绝后查看、应用并复测', (t) =>
  browserLab(t, async ({ p, click, visible }) => {
    await click('体验 AI 纠错')
    await click('运行五笔订单')
    await visible('3 / 5')
    await click('拒绝建议')
    await click('重新查看预置建议')
    await click('确认应用建议')
    await p.getByText(/副本已修改/).waitFor()
    await click('重新运行五笔订单')
    await visible('5 / 5')
  }))
