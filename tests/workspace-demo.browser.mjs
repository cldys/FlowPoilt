import test from 'node:test'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { withHttp } from './http-fixture.mjs'
import { workspaceDemo } from '../delivery/workspace-demo.mjs'

test('X07 · 运营登录后从业务模板预检错单、离线修复并只读回放', async (t) => {
  await withHttp(
    t,
    async ({ base, cfg }) => {
      const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        page.setDefaultTimeout(8000)
        await workspaceDemo(page, new URL(base).origin, cfg.DEMO_PASSWORD)
      } finally {
        await browser.close()
      }
    },
    resolve('apps/web/dist'),
  )
})
