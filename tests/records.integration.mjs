import test from 'node:test'
import assert from 'node:assert/strict'
import { withHttp } from './http-fixture.mjs'
import { fixture } from './runtime-fixture.mjs'
import contracts from '../packages/contracts/dist/index.js'

test('X01 按序号恢复事件流，详情只读且隔离账号和撤销的会话', async (t) => {
  await withHttp(t, async (ctx) => {
    const { base, db, login, request } = ctx
    const { api, token, draft, start, drain } = await fixture(ctx)
    const flow = await draft()
    const job = await start(flow)
    const path = '/executions/' + job.id
    const other = await login('operator-d')
    for (const suffix of ['', '/events'])
      assert.equal((await request(path + suffix, other)).status, 404)
    const online = await request(path + '/events', token)
    assert.match(online.headers.get('content-type'), /event-stream/)
    const stream = online.body.getReader()
    let initial = ''
    while (!initial.includes('id: 0'))
      initial += new TextDecoder().decode((await stream.read()).value)
    await stream.cancel()
    await drain(job)
    const detail = contracts.executionDetail.parse(await api(path))
    assert.equal(detail.status, 'SUCCEEDED')
    assert.equal(detail.steps.length, 5)
    assert.equal(detail.steps[2].port, 'yes')
    assert.equal(detail.actions.length, 1)
    assert.equal(detail.actions[0].amount, 2000)
    const resumed = await fetch(base + path + '/events?after=0', {
      headers: { cookie: token, 'Last-Event-ID': '2' },
    })
    const body = await resumed.text()
    assert.deepEqual(
      [...body.matchAll(/^id: (\d+)/gm)].map((m) => Number(m[1])),
      [3, 4, 5],
    )
    assert.match(body, /event: complete/)
    assert.equal((await request(path + '/events?after=99', token)).status, 400)
    assert.deepEqual(await api(path), detail)
    assert.equal((await db.query('SELECT remaining FROM demo_inventory'))[0].remaining, 9)
    const second = await start(flow, { userId: 'U04' })
    const live = await request('/executions/' + second.id + '/events', token)
    assert.equal((await request('/auth/logout', token, {})).status, 204)
    assert.match(await live.text(), /event: revoked/)
  })
})
