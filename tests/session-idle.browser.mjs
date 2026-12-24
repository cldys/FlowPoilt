import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { withHttp } from './http-fixture.mjs'

test('仅前台操作续期，画布连续输入合并上报，退出后停止', async (t) => {
  await withHttp(
    t,
    async ({ base, cfg, db }) => {
      const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
      try {
        const page = await browser.newPage({ viewport: { width: 1360, height: 810 } })
        page.setDefaultTimeout(5500)
        await page.clock.install()
        const advance = () => page.clock.fastForward('05:00')
        // Restoring focus triggers a profile check. Don't fast-forward its network timeout.
        const expectProfile = async (act, status = 200) => {
          const [res] = await Promise.all([page.waitForResponse(base + '/me'), act()])
          assert.equal(res.status(), status)
          if (res.ok()) assert.equal(await res.finished(), null)
        }
        // Headless tabs can stay visible even when another tab is brought to the front.
        const setHidden = (hidden) =>
          page.evaluate((value) => {
            Object.defineProperty(document, 'hidden', { configurable: true, value })
            Object.defineProperty(document, 'visibilityState', {
              configurable: true,
              value: value ? 'hidden' : 'visible',
            })
            document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
          }, hidden)
        const click = (name) => page.getByRole('button', { name, exact: true }).click()
        const activity = base + '/auth/activity'
        let reports = 0
        page.on('request', (request) => {
          if (request.url() === activity) reports++
        })
        const expectReport = async (act) => {
          const [response] = await Promise.all([page.waitForResponse(activity), act()])
          assert.equal(response.request().method(), 'POST')
          assert.equal(response.status(), 204)
        }
        const expiry = async () =>
          (await db.query('SELECT expires_at FROM auth_sessions'))[0].expires_at

        await page.goto(new URL('/#/login', base).href)
        await page.locator('#email').fill('operator-a@flowpilot.test')
        await page.locator('#password').fill(cfg.DEMO_PASSWORD)
        await click('登录')
        const template = page.locator('.examples button').filter({ hasText: '会员满额礼' })
        await template.waitFor()
        await db.query("UPDATE auth_sessions SET expires_at = now() + interval '10 minutes'")
        const before = await expiry()
        await page.reload()
        await template.waitFor()
        await page.mouse.move(200, 250)
        await expectProfile(advance)
        assert.equal(reports, 0)
        assert.deepEqual(await expiry(), before)

        await expectReport(() => template.click())
        assert.ok((await expiry()) > before)
        await page.clock.runFor(2500)
        assert.equal(reports, 1, '一次鼠标点击只上报一次')
        await click('保存并编排')
        await page.locator('.react-flow__node[data-id="coupon"]').click()
        const amount = page.getByLabel('券面额（元）')
        await amount.waitFor()
        // Run the pending input timer before simulating a long idle interval.
        await expectReport(() => page.clock.runFor(2500))
        await expectProfile(advance)

        await expectReport(() => page.keyboard.press('Tab'))
        await expectProfile(advance)
        const previous = reports
        await expectReport(() => amount.fill('35'))
        await amount.pressSequentially('.12')
        await page.getByText('修订 1 · 未保存').waitFor()
        assert.equal(reports, previous + 1)
        await expectReport(() => page.clock.runFor(2500))
        assert.equal(reports, previous + 2)
        await amount.fill('40')
        await expectReport(() => setHidden(true))
        const lastEdit = reports
        await advance()
        await expectProfile(() => setHidden(false))
        await setHidden(true)
        await advance()
        await expectProfile(() => setHidden(false))
        assert.equal(reports, lastEdit, '没有新操作时切换标签页和后台等待均不续期')

        page.once('dialog', (dialog) => dialog.accept())
        await click('返回工作台')
        await click('退出登录')
        await page.locator('#email').waitFor()
        const loggedOut = reports
        await page.keyboard.press('Tab')
        await expectProfile(advance, 401)
        assert.equal(reports, loggedOut)

        await page.locator('#email').fill('operator-a@flowpilot.test')
        await page.locator('#password').fill(cfg.DEMO_PASSWORD)
        await click('登录')
        await template.waitFor()
        await db.query('UPDATE auth_sessions SET expires_at=now() WHERE revoked_at IS NULL')
        await expectProfile(advance, 401)
        await template.waitFor({ state: 'hidden' })
        assert.equal(reports, loggedOut)
      } finally {
        await browser.close()
      }
    },
    fileURLToPath(new URL('../apps/web/dist', import.meta.url)),
  )
})
