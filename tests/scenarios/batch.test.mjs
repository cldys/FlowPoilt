import { test, assert, lab, randomUUID } from './fixture.mjs'
import { browserLab } from './browser.mjs'
import contracts from '../../packages/contracts/dist/index.js'
test('SC05 · 只重置确认时的本人场景，保留他人、草稿、审批和发布', (t) =>
  lab(t, async ({ actor, login, db }) => {
    const a = await actor(await login('operator-a')),
      b = await actor(await login('operator-d'))
    const reviewer = await actor(await login('approver-b'))
    const flow = await a.api('/workflows', {
      title: '已发布的满额礼',
      brief: '',
      document: contracts.template('reward'),
    })
    const url = '/workflows/' + flow.id
    const approval = await a.api(url + '/submissions', { revision: 1 })
    await reviewer.api('/approvals/' + approval.id + '/decision', { decision: 'APPROVED' })
    await a.api(url + '/releases', { revision: 1, approvalId: approval.id })
    const snapshot = async () =>
      Promise.all([
        a.api(url),
        a.api(url + '/releases'),
        a.api('/approvals/' + approval.id),
        db.query('SELECT * FROM demo_actions'),
      ])
    const before = await snapshot()
    const first = await a.run(await a.open('S01'), 'start')
    const other = await b.run(await b.open('S01'), 'start')
    const root = '/scenario-sessions',
      target = root + '/reset-mine'
    const request = async () => ({
      key: randomUUID(),
      confirm: true,
      sessions: await a.api(root),
    })
    const stale = await request()
    const second = await a.run(await a.open('S05'))
    assert.equal((await a.http(target, stale)).status, 409)
    const input = await request()
    assert.equal((await b.http(target, input)).status, 409)
    assert.equal((await a.http(target, { ...input, confirm: false })).status, 400)
    assert.deepEqual(await a.read(first), first)
    assert.deepEqual(await a.read(second), second)
    assert.deepEqual(await a.api(target, input), { reset: 2 })
    assert.deepEqual(await a.api(target, input), { reset: 2 })
    for (const old of [first, second]) {
      const fresh = await a.read(old)
      assert.deepEqual(fresh.seed, old.seed)
      assert.equal(fresh.generation, old.generation + 1)
      assert.equal(fresh.current, null)
      assert.deepEqual(fresh.history, [])
    }
    assert.deepEqual(await b.read(other), other)
    assert.deepEqual(await snapshot(), before)
  }))
test('SC05 · 浏览器列出本人两项，取消无写入', (t) =>
  browserLab(t, async ({ p, enter, visible, click }) => {
    for (const code of ['S01', 'S03']) {
      await enter(code)
      await click('一键运行全部')
      await visible('重新运行全部')
      await click('全部场景')
    }
    let count = 0
    p.on('request', (r) => {
      if (r.url().endsWith('/reset-mine')) count++
    })
    await click('重置我的全部体验')
    assert.equal(await p.locator('dialog li').count(), 2)
    await click('取消')
    assert.equal(count, 0)
    await click('重置我的全部体验')
    await click('确认重置')
    await visible('已重置 2 个场景，其他数据保持不变。')
    assert.equal(count, 1)
    await enter('S01')
    await visible('0 / 4')
  }))
