import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { withHttp } from './http-fixture.mjs'

test('实际浏览器验证编辑、冲突、个人记录和不同账号的工作台', async (t) => {
  await withHttp(
    t,
    async ({ base, cfg }) => {
      // Serve the built UI on the ephemeral API port so the test never uses a developer session.
      const browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH || undefined,
      })
      const errors = []
      try {
        const ctx = await browser.newContext({ viewport: { width: 1360, height: 810 } })
        ctx.setDefaultTimeout(8000)
        ctx.on('page', (tab) => tab.on('pageerror', (error) => errors.push(error.message)))
        const page = await ctx.newPage()
        const url = new URL('/', base).href
        const click = (label) => page.getByRole('button', { name: label, exact: true }).click()
        const visible = (label) => page.getByText(label, { exact: true }).first().waitFor()
        const login = async (account) => {
          await page.locator('#email').fill(account + '@flowpilot.test')
          await page.locator('#password').fill(cfg.DEMO_PASSWORD)
          await click('登录')
        }
        await page.goto(url)
        await click('登录工作台')
        await click('已下单')
        await visible('已下单用户会获得 100 积分。')
        await login('operator-a')
        await visible('还没有草稿')
        await page.locator('.examples button').filter({ hasText: '会员满额礼' }).click()
        await click('保存草稿')
        await page.locator('button.row').waitFor()
        await page.reload()
        await page.locator('button.row').click()
        await visible('编辑草稿')
        const other = await ctx.newPage()
        await other.goto(url)
        await other.locator('button.row').click()
        await other.locator('#brief').fill('会员单笔满 100 元可领券')
        await other.getByRole('button', { name: '保存草稿' }).click()
        await other.locator('.draftDialog').waitFor({ state: 'hidden' })
        await click('保存草稿')
        await visible('另存为副本')
        await page.locator('.differences').getByText('会员单笔满 100 元可领券').waitFor()
        await click('取消')
        await other.close()
        await visible('会员单笔满 100 元可领券')
        await page.getByLabel('搜索草稿').fill('没有这个名字')
        await visible('没有匹配的草稿')
        await page.setViewportSize({ width: 390, height: 844 })
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        await click('操作记录')
        await visible('创建草稿')
        await visible('修改草稿')
        await click('退出登录')
        await login('operator-d')
        await visible('还没有草稿')
        await click('退出登录')
        await login('approver-b')
        await visible('当前账号最近的 50 次操作')
        assert.equal(await page.getByRole('button', { name: '新建草稿' }).count(), 0)
        assert.deepEqual(errors, [])
      } finally {
        await browser.close()
      }
    },
    fileURLToPath(new URL('../apps/web/dist', import.meta.url)),
  )
})
