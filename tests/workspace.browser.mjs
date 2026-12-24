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
        await page.getByLabel('筛选活动状态').selectOption({ label: '已发布' })
        await page.getByLabel('搜索营销活动').fill('旧活动')
        await page.locator('.examples button').filter({ hasText: '会员满额礼' }).click()
        await click('保存草稿')
        const table = page.getByRole('table', { name: '我的营销活动' })
        await table.getByText('草稿', { exact: true }).waitFor()
        await page.reload()
        await table.getByRole('button', { name: '编辑', exact: true }).click()
        await visible('编辑草稿')
        const other = await ctx.newPage()
        await other.goto(url)
        await other.getByRole('table').getByText('会员满额礼', { exact: true }).click()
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

test('活动表格按最新状态筛选，搜索与更新时间排序可组合，重试和行内操作有效', async (t) => {
  await withHttp(
    t,
    async ({ base, login, request, db }) => {
      const owner = await login('operator-a')
      const reviewer = await login('approver-b')
      const send = async (path, data, token = owner, method) => {
        const res = await request(path, token, data, method)
        assert.ok(res.ok, path + ' ' + res.status)
        return res.json()
      }
      const rule = { brief: '会员单笔实付满 100 元', document: contracts.template('reward') }
      const cases = [
        ['春季满额礼', '待审批', '2026-03-01'],
        ['夏季满额礼', '待发布', '2026-09-01'],
        ['秋季满额礼', '已驳回', '2026-09-01'],
        ['冬季满额礼', '已发布', '2025-12-01'],
        ['会员周年庆', '草稿', '2026-01-01'],
        ['元旦满额礼', '待审批', '2027-01-01'],
      ]
      for (const [title, status, updatedAt] of cases) {
        const { id } = await send('/workflows', { ...rule, title })
        const path = '/workflows/' + id
        const { id: approvalId } = await send(path + '/submissions', { revision: 1 })
        if (status !== '待审批')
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
        await db.query('UPDATE workflows SET updated_at=$1 WHERE id=$2', [updatedAt, id])
      }
      // 同时更新的活动在两种排序方向下都应保留接口返回的相对顺序。
      const tied = (await send('/workflows?includeStatus=1'))
        .map((d) => d.title)
        .filter((title) => title === '夏季满额礼' || title === '秋季满额礼')
      assert.equal(tied.length, 2)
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
        const table = page.getByRole('table', { name: '我的营销活动' })
        await table.waitFor()
        assert.deepEqual(await table.getByRole('columnheader').allTextContents(), [
          '活动名称',
          '当前状态',
          '最新版本',
          '生效版本',
          '更新时间',
          '操作',
        ])
        const rows = table.locator('tbody tr')
        const titles = () => rows.locator('td:first-child b').allTextContents()
        const sort = table.getByRole('columnheader', { name: '更新时间' })
        const filter = page.getByRole('combobox', { name: '筛选活动状态' })
        const search = page.getByLabel('搜索营销活动')
        const latest = ['元旦满额礼', ...tied, '春季满额礼', '会员周年庆', '冬季满额礼']
        assert.equal(await sort.getAttribute('aria-sort'), 'descending')
        assert.deepEqual(await titles(), latest)
        for (const [title, status] of cases) {
          const cells = rows.filter({ hasText: title }).getByRole('cell')
          assert.equal(await cells.nth(1).textContent(), status)
          assert.equal(await cells.nth(2).textContent(), status === '草稿' ? 'V2' : 'V1')
          assert.equal(
            await cells.nth(3).textContent(),
            ['草稿', '已发布'].includes(status) ? 'V1' : '—',
          )
        }
        for (const [title, status] of cases.slice(1, 5)) {
          await filter.selectOption({ label: status })
          assert.deepEqual(await titles(), [title])
        }
        await filter.selectOption({ label: '待审批' })
        await search.fill('单笔实付')
        assert.deepEqual(await titles(), ['元旦满额礼', '春季满额礼'])
        await page.getByRole('heading', { name: /我的营销活动.*2 \/ 6/ }).waitFor()
        await sort.getByRole('button').press('Enter')
        assert.equal(await sort.getAttribute('aria-sort'), 'ascending')
        assert.deepEqual(await titles(), ['春季满额礼', '元旦满额礼'])
        await search.fill('元旦')
        assert.deepEqual(await titles(), ['元旦满额礼'])
        await filter.selectOption({ label: '已发布' })
        await page.getByText('没有匹配的营销活动').waitFor()
        await page.getByRole('button', { name: '清空筛选' }).click()
        assert.equal(await search.inputValue(), '')
        assert.equal(await filter.inputValue(), '')
        assert.deepEqual(await titles(), [
          '冬季满额礼',
          '会员周年庆',
          '春季满额礼',
          ...tied,
          '元旦满额礼',
        ])
        await sort.getByRole('button').click()
        assert.deepEqual(await titles(), latest)
        await page.setViewportSize({ width: 1024, height: 768 })
        await search.fill('仅限周年')
        await rows.getByText('会员周年庆').waitFor()
        assert.equal(await rows.count(), 1)
        for (const label of ['草稿', 'V2', 'V1', '编辑', '审批', '编排流程']) {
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
