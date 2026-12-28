import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { withHttp } from './http-fixture.mjs'
import { workspaceDemo } from '../delivery/workspace-demo.mjs'

test('X07 · 从规则离线生成场景，修正漏发和多发后整组复测并只读回放', async (t) => {
  await withHttp(
    t,
    async ({ base, cfg, db }) => {
      const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        page.setDefaultTimeout(8000)
        const unwanted = []
        page.on('request', (req) => {
          if (/\/simulations\/examples|\/ai\/sessions\/[^/]+\/messages/.test(req.url()))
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
        assert.equal(second.set_version_id, first.set_version_id)
        assert.deepEqual(second.scene_ids, first.scene_ids)
        const mistakes = first.results.flatMap((r) =>
          r.assertions.flatMap((a) => a.differences.filter((d) => d.field === 'couponsFen')),
        )
        assert.deepEqual(mistakes.map((d) => d.message.slice(0, 2)).sort(), ['多发', '漏发'])
        assert.deepEqual(
          second.results.map((r) => r.status),
          Array(6).fill('passed'),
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
