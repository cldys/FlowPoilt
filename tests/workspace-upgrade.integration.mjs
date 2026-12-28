import test from 'node:test'
import assert from 'node:assert/strict'
import { withHttp } from './http-fixture.mjs'
import { fixture } from './runtime-fixture.mjs'
import contracts from '../packages/contracts/dist/index.js'

test('新库不再提供访客目录、会话和写接口，工作台仍要求登录', async (t) => {
  await withHttp(t, async ({ request, login }) => {
    for (const cookie of ['', await login('operator-a')]) {
      for (const [path, body] of [
        ['/scenarios'],
        ['/scenario-sessions'],
        ['/scenarios/S05/sessions', {}],
        ['/scenario-sessions/old'],
        ['/scenario-sessions/reset-mine', {}],
        ['/scenario-sessions/old/copy-draft', {}],
        ['/scenario-sessions/old/reset', {}],
        ['/scenario-sessions/old/reward', {}],
        ['/scenario-sessions/old/runs/old'],
        ['/scenario-sessions/old/runs', {}],
      ]) {
        const response = await request(path, cookie, body)
        assert.equal(response.status, 404, path)
        assert.equal(response.headers.get('set-cookie'), null)
      }
    }
    assert.equal((await request('/simulations/examples')).status, 401)
  })
})

test('升级只清理临时体验，保留另存的草稿、仿真、审批和发布历史', async (t) => {
  await withHttp(t, async (ctx) => {
    const { db, request, login } = ctx
    const previous = db.migrations.findIndex(
      (m) => m.constructor.name === 'Scenes1797292813000',
    )
    assert.ok(previous >= 0)
    const { api } = await fixture(ctx)
    const document = contracts.template('reward')
    const draft = await api('/workflows', {
      title: '会员满额礼 · 体验副本',
      brief: '',
      document,
    })
    const path = '/workflows/' + draft.id
    const [example] = await api('/simulations/examples')
    const report = await api('/simulations', {
      ...example,
      workflowId: draft.id,
      definitionSnapshot: document.definition,
      command: { mode: 'all' },
    })
    const approval = await api(path + '/submissions', { revision: 1 })
    const decision = await request(
      '/approvals/' + approval.id + '/decision',
      await login('approver-b'),
      {
        decision: 'APPROVED',
      },
    )
    assert.ok(decision.ok)
    await api(path + '/releases', { revision: 1, approvalId: approval.id })
    const snapshot = () =>
      Promise.all(
        [
          path,
          path + '/releases',
          '/approvals/' + approval.id,
          '/simulations/' + report.id,
        ].map((url) => api(url)),
      )
    const before = await snapshot()

    // Seed through the matching API first. The legacy schema lacks the active workflow view.
    for (let i = db.migrations.length - 1; i > previous; i--) await db.undoLastMigration()
    const [{ id }] = await db.query(`
      INSERT INTO scenario_sessions(owner,code,seed,draft)
      VALUES ('guest/test','S05','{}','{}') RETURNING id`)
    await db.query(
      `INSERT INTO scenario_receipts(scene_id,key,signature,response)
      VALUES ($1,gen_random_uuid(),'copy',$2)`,
      [id, { id: draft.id }],
    )
    await db.query(
      `INSERT INTO simulation_runs(scene_id,generation,scene_meta,name,definition_snapshot,initial_state,events,state)
      SELECT $1,1,'{}',name,definition_snapshot,initial_state,events,state FROM simulation_runs WHERE id=$2`,
      [id, report.id],
    )
    assert.equal((await db.query('SELECT id FROM simulation_runs')).length, 2)

    // A dependency blocks the last DROP. All preceding deletions must roll back.
    await db.query('CREATE VIEW legacy_sessions AS SELECT id FROM scenario_sessions')
    await assert.rejects(db.runMigrations(), { code: '2BP01' })
    assert.equal((await db.query('SELECT id FROM simulation_runs')).length, 2)
    assert.deepEqual(await db.query('SELECT scene_id FROM scenario_receipts'), [
      { scene_id: id },
    ])
    await db.query('DROP VIEW legacy_sessions')

    await db.runMigrations()
    assert.deepEqual(await db.query('SELECT id FROM simulation_runs'), [{ id: report.id }])
    assert.deepEqual(
      await db.query(`SELECT to_regclass('scenario_sessions') AS sessions,
      to_regclass('scenario_receipts') AS receipts`),
      [{ sessions: null, receipts: null }],
    )
    assert.deepEqual(
      await db.query(`SELECT column_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name='simulation_runs'
      AND (column_name IN ('scene_id','scene_meta','generation')
        OR (column_name='workflow_id' AND is_nullable='YES'))`),
      [],
    )
    assert.deepEqual(await snapshot(), before)
    const other = await login('operator-d')
    assert.equal((await request('/simulations/' + report.id, other)).status, 404)
    assert.equal((await db.runMigrations()).length, 0)
  })
})
