import { chromium } from 'playwright'
import { resolve } from 'node:path'
import { lab, assert } from './fixture.mjs'
export function browserLab(t, test) {
  return lab(
    t,
    async (env) => {
      const browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH || undefined,
      })
      const p = await browser.newPage({ viewport: { width: 1360, height: 900 } })
      const errors = []
      p.on('pageerror', (e) => errors.push(e.message))
      p.setDefaultTimeout(6500)
      const click = (name) => p.getByRole('button', { name, exact: true }).click()
      const visible = (text) => p.getByText(text, { exact: true }).first().waitFor()
      const enter = (code) => p.locator('.scTile').filter({ hasText: code }).click()
      try {
        await p.goto(new URL('/', env.base).href)
        await p.locator('.scTile').first().waitFor()
        await test({ ...env, p, click, visible, enter })
        assert.deepEqual(errors, [])
      } finally {
        await browser.close()
      }
    },
    resolve('apps/web/dist'),
  )
}
