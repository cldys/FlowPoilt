import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { withHttp } from './http-fixture.mjs'
import { workspaceDemo } from '../delivery/workspace-demo.mjs'

test('X07 · 离线手动添加满额与跨日场景，修正漏发和多发后整组复测并只读回放', async (t) => {
  const provider = process.env.FLOWPILOT_AI_PROVIDER
  process.env.FLOWPILOT_AI_PROVIDER = 'off'
  t.after(() => {
    if (provider === undefined) delete process.env.FLOWPILOT_AI_PROVIDER
    else process.env.FLOWPILOT_AI_PROVIDER = provider
  })
  await withHttp(
    t,
    async ({ base, cfg, db }) => {
      const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        page.setDefaultTimeout(8000)
        const unwanted = []
        page.on('request', (req) => {
          if (
            new URL(req.url()).origin !== new URL(base).origin ||
            /\/simulations\/examples|\/ai\/sessions\/[^/]+\/messages/.test(req.url())
          )
            unwanted.push(req.url())
        })
        await workspaceDemo(page, new URL(base).origin, cfg.DEMO_PASSWORD)
        assert.deepEqual(unwanted, [])
        const runs = await db.query('SELECT * FROM rehearsal_runs ORDER BY created_at')
        assert.deepEqual(
          runs.map((run) => run.different),
          [2, 0],
        )
        const [first, second] = runs
        assert.equal(first.summary.failed, 2)
        assert.equal(second.summary.passed, 2)
        const [{ scenes }] = await db.query('SELECT scenes FROM rehearsal_sets WHERE id=$1', [
          first.set_version_id,
        ])
        assert.deepEqual(
          scenes.map((s) => s.origin),
          ['手工', '手工'],
        )
        assert.deepEqual(
          scenes.map((s) => s.sample.expected.map((e) => e.couponsFen)),
          [[[2000]], [[2000], []]],
        )
        const [firstOrder, repurchase] = scenes[1].sample.events
        assert.equal(firstOrder.userId, repurchase.userId)
        assert.equal(
          Date.parse(repurchase.occurredAt) - Date.parse(firstOrder.occurredAt),
          86400000,
        )
        assert.equal(second.set_version_id, first.set_version_id)
        assert.deepEqual(second.scene_ids, first.scene_ids)
        const mistakes = first.results.flatMap((r) =>
          r.assertions.flatMap((a) => a.differences.filter((d) => d.field === 'couponsFen')),
        )
        assert.deepEqual(mistakes.map((d) => d.message.slice(0, 2)).sort(), ['多发', '漏发'])
        assert.deepEqual(
          second.results.map((r) => r.status),
          ['passed', 'passed'],
        )
        assert.deepEqual(await db.query('SELECT * FROM ai_calls'), [])
        assert.deepEqual(await db.query('SELECT * FROM demo_actions'), [])
      } finally {
        await browser.close()
      }
    },
    resolve('apps/web/dist'),
  )
})
