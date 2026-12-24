import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import contracts from '../packages/contracts/dist/index.js'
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
        await visible('还没有营销活动')
        await page.getByRole('heading', { name: /我的营销活动/ }).waitFor()
        await page.locator('.examples button').filter({ hasText: '会员满额礼' }).click()
        await click('保存草稿')
        await page.getByLabel('营销活动列表').getByText('草稿', { exact: true }).waitFor()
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
        await page.getByLabel('搜索营销活动').fill('没有这个名字')
        await visible('没有匹配的营销活动')
        await page.setViewportSize({ width: 1280, height: 800 })
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        await click('操作记录')
        await visible('创建草稿')
        await visible('修改草稿')
        await click('退出登录')
        await login('operator-d')
        await visible('还没有营销活动')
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

test('营销活动按行展示修订状态，搜索后可区分新稿和生效版，加载失败能重试', async (t) => {
  await withHttp(
    t,
    async ({ base, login, request }) => {
      const owner = await login('operator-a')
      const reviewer = await login('approver-b')
      const send = async (path, data, token = owner, method) => {
        const res = await request(path, token, data, method)
        assert.ok(res.ok, path + ' ' + res.status)
        return res.json()
      }
      const rule = { brief: '会员单笔实付满 100 元', document: contracts.template('reward') }
      const cases = [
        ['春季满额礼', '待审批'],
        ['夏季满额礼', '待发布'],
        ['秋季满额礼', '已驳回'],
        ['冬季满额礼', '已发布'],
        ['会员周年庆', '草稿'],
      ]
      for (const [title, status] of cases) {
        const { id } = await send('/workflows', { ...rule, title })
        const path = '/workflows/' + id
        const { id: approvalId } = await send(path + '/submissions', { revision: 1 })
        if (status === '待审批') continue
        await send(
          '/approvals/' + approvalId + '/decision',
          status === '已驳回'
            ? { decision: 'REJECTED', comment: '请核对面额' }
            : { decision: 'APPROVED' },
          reviewer,
        )
        if (status === '已发布' || status === '草稿') {
          await send(path + '/releases', { revision: 1, approvalId })
          if (status === '草稿')
            await send(
              path + '/draft',
              { title, brief: '仅限周年活动', baseRevision: 1 },
              owner,
              'PUT',
            )
        }
      }
      const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
      try {
        const page = await browser.newPage({ viewport: { width: 1360, height: 810 } })
        page.setDefaultTimeout(5000)
        const url = new URL('/', base).href
        const [name, value] = owner.split('=')
        await page.context().addCookies([{ url, name, value }])
        await page.route('**/api/workflows?includeStatus=1', (route) => route.abort(), {
          times: 1,
        })
        await page.goto(url)
        await page.getByRole('button', { name: '加载失败，点击重试' }).click()
        const rows = page.locator('.draftRow')
        for (const [title, status] of cases) {
          await rows.filter({ hasText: title }).getByText(status, { exact: true }).waitFor()
        }
        assert.equal(await rows.count(), 5)
        await page.setViewportSize({ width: 1024, height: 768 })
        await page.getByLabel('搜索营销活动').fill('仅限周年')
        await rows.getByText('会员周年庆').waitFor()
        assert.equal(await rows.count(), 1)
        for (const label of ['草稿', '修订 2', '修订 1 生效中', '审批', '编排流程']) {
          assert.ok(await rows.getByText(label, { exact: true }).isVisible(), label)
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        await rows.getByRole('button', { name: '审批', exact: true }).click()
        await page.getByRole('button', { name: '提交审批' }).waitFor()
        await page.getByRole('button', { name: '工作台', exact: true }).click()
        await rows.filter({ hasText: '会员周年庆' }).getByText('编排流程').click()
        await page.getByText('修订 2 · 已保存').waitFor()
      } finally {
        await browser.close()
      }
    },
    fileURLToPath(new URL('../apps/web/dist', import.meta.url)),
  )
})
