import { test, assert, lab, path, write } from './fixture.mjs'
import { browserLab } from './browser.mjs'
test('SC08 · 访客权限与草稿白名单、动态撤权和跨用户隔离', (t) =>
  lab(t, async ({ actor, db, login }) => {
    const anon = await actor()
    const s = await anon.run(await anon.open('S06'), 'start', { mode: 'exhaust' })
    const route = path(s) + '/copy-draft'
    const body = { ...write(s), guest: true }
    for (const url of [
      route,
      '/workflows',
      '/workflows/' + s.id + '/releases',
      '/approvals/' + s.id + '/decision',
      '/published-events',
      '/executions',
      '/ai/sessions',
    ])
      assert.equal((await anon.http(url, body)).status, 401, url)
    assert.deepEqual(await db.query('SELECT * FROM workflows'), [])
    const cookie = await login('operator-a')
    const op = await actor(cookie + '; ' + anon.cookie)
    const other = await actor(await login('operator-d'))
    const approver = await actor((await login('approver-b')) + '; ' + anon.cookie)
    assert.equal((await other.http(route, body)).status, 404)
    assert.equal((await approver.http(route, body)).status, 403)
    assert.equal((await op.http(route, { ...body, document: s.draft })).status, 400)
    const [{ id }, same] = await Promise.all([op.api(route, body), op.api(route, body)])
    assert.equal(id, same.id)
    const saved = await op.api('/workflows/' + id)
    assert.deepEqual(saved.document, s.draft)
    assert.equal(saved.revision, 1)
    assert.equal(saved.brief, '')
    assert.deepEqual(await op.api('/workflows/' + id + '/releases'), [])
    assert.deepEqual(await op.api('/approvals'), [])
    assert.deepEqual(await db.query('SELECT * FROM executions'), [])
    assert.deepEqual(await db.query('SELECT * FROM demo_actions'), [])
    const owned = await op.open('S03')
    const copy = path(owned) + '/copy-draft'
    assert.equal((await other.http(copy, { ...write(owned), guest: false })).status, 404)
    await op.api(copy, { ...write(owned), guest: false })
    assert.equal((await op.api('/workflows')).length, 2)
    await db.query(
      "DELETE FROM user_roles WHERE user_id=(SELECT id FROM users WHERE email='operator-a@flowpilot.test')",
    )
    assert.equal((await op.http(copy, { ...write(owned), guest: false })).status, 403)
  }))
test('浏览器 · 访客登录后再次确认复制，打开运营草稿', (t) =>
  browserLab(t, async ({ p, cfg, db, click, enter }) => {
    await enter('S06')
    await click('模拟重试耗尽')
    await p.getByText(/重试耗尽 · 停在积分节点/).waitFor()
    await click('登录后另存为草稿')
    await p.locator('#email').fill('operator-a@flowpilot.test')
    await p.locator('#password').fill(cfg.DEMO_PASSWORD)
    await click('登录')
    await p.getByText('复制访客流程 · 异常执行与恢复').waitFor()
    assert.deepEqual(await db.query('SELECT * FROM workflows'), [])
    await click('另存为草稿')
    await p.locator('.nodeCard').first().waitFor()
    assert.equal(await p.locator('.nodeCard').count(), 5)
  }))
