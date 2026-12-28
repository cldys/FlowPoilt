import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import contracts from '../packages/contracts/dist/index.js'
import { withHttp } from './http-fixture.mjs'
import { fixture } from './runtime-fixture.mjs'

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
        for (const path of ['', '#/scenarios', '#/login/copy']) {
          await page.goto(url + path)
          await page.getByRole('heading', { name: '登录工作台' }).waitFor()
          assert.equal(await page.getByRole('button', { name: '测试场景中心' }).count(), 0)
        }
        await click('已下单')
        await visible('已下单用户会获得 100 积分。')
        await login('operator-a')
        await visible('还没有营销活动')
        await page.goto(url + '#/scenarios')
        await page.reload()
        await visible('还没有营销活动')
        assert.equal(await page.getByRole('button', { name: '测试场景中心' }).count(), 0)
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
        const avatar = page.getByRole('button', { name: /个人菜单/ })
        const activity = page.getByRole('menuitem', { name: '操作记录' })
        await avatar.click()
        await activity.click()
        await visible('创建草稿')
        await visible('修改草稿')
        assert.equal(page.url(), url + '#/activity')
        assert.equal(await avatar.getAttribute('aria-expanded'), 'false')
        await page.reload()
        await visible('修改草稿')
        await click('退出登录')
        await login('operator-d')
        await visible('还没有营销活动')
        await page.goto(url + '#/activity')
        await visible('登录工作台')
        assert.equal(await page.getByText(/创建草稿|修改草稿|会员满额礼/).count(), 0)
        await click('退出登录')
        await login('approver-b')
        await page.getByRole('button', { name: '工作台', exact: true }).waitFor()
        await page
          .getByText(/待我审批/)
          .first()
          .waitFor()
        assert.equal(await page.getByRole('button', { name: '新建草稿' }).count(), 0)
        await avatar.press('Enter')
        await activity.waitFor()
        await page.keyboard.press('Enter')
        await visible('当前账号最近的 50 次操作')
        await visible('登录工作台')
        assert.equal(await page.getByText(/创建草稿|修改草稿|会员满额礼/).count(), 0)
        assert.deepEqual(errors, [])
      } finally {
        await browser.close()
      }
    },
    fileURLToPath(new URL('../apps/web/dist', import.meta.url)),
  )
})

test('头像菜单独立于一级导航，支持键盘、外部点击和切换页面关闭', async (t) => {
  await withHttp(
    t,
    async ({ base, login }) => {
      const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
      try {
        const page = await browser.newPage({ viewport: { width: 1024, height: 768 } })
        page.setDefaultTimeout(5500)
        const url = new URL('/', base).href
        const [name, value] = (await login('operator-a')).split('=')
        await page.context().addCookies([{ url, name, value }])
        await page.goto(url)
        const title = page.getByRole('heading', { name: /我的营销活动/ })
        await title.waitFor()
        assert.equal(await page.getByRole('navigation').getByText('操作记录').count(), 0)
        const avatar = page.getByRole('button', { name: /运营甲.*个人菜单/ })
        const activity = page.getByRole('menuitem', { name: '操作记录' })
        await avatar.press('Enter')
        await activity.waitFor()
        assert.equal(await avatar.getAttribute('aria-expanded'), 'true')
        assert.ok(await activity.evaluate((item) => item === document.activeElement))
        assert.ok(
          await activity.evaluate((item) => {
            const { left, right, top, bottom } = item.getBoundingClientRect()
            return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight
          }),
        )
        await page.keyboard.press('Escape')
        await activity.waitFor({ state: 'hidden' })
        assert.ok(await avatar.evaluate((button) => button === document.activeElement))
        assert.equal(page.url(), url)
        await avatar.click()
        await activity.waitFor()
        await title.click()
        await activity.waitFor({ state: 'hidden' })
        assert.equal(page.url(), url)
        await avatar.click()
        await activity.waitFor()
        await page.goto(url + '#/approvals')
        await activity.waitFor({ state: 'hidden' })
        assert.equal(await avatar.getAttribute('aria-expanded'), 'false')
      } finally {
        await browser.close()
      }
    },
    fileURLToPath(new URL('../apps/web/dist', import.meta.url)),
  )
})

test('工作台按修订处理驳回、发布与再次编辑，失败不产生新申请', async (t) => {
  await withHttp(
    t,
    async ({ base, login, request }) => {
      const owner = await login('operator-a')
      const reviewer = await login('approver-b')
      async function send(path, body, token = owner, method) {
        const res = await request(path, token, body, method)
        assert.ok(res.ok, path + ' ' + res.status)
        return res.json()
      }
      const { id } = await send('/workflows', { title: '会员满额礼', brief: '' })
      const path = '/workflows/' + id
      const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
      try {
        const page = await browser.newPage({ viewport: { width: 1024, height: 768 } })
        page.setDefaultTimeout(5500)
        const url = new URL('/', base).href
        const [name, value] = owner.split('=')
        await page.context().addCookies([{ url, name, value }])
        const click = (name) => page.getByRole('button', { name, exact: true }).click()
        const dialog = page.getByRole('dialog')
        const table = page.getByRole('table', { name: '我的营销活动' })
        await page.goto(url)
        await click('提交审批')
        await click('确认提交')
        await dialog.getByRole('alert').filter({ hasText: '编排流程' }).waitFor()
        assert.deepEqual(await send('/approvals'), [])
        await page.keyboard.press('Escape')

        const update = (baseRevision) =>
          send(
            path + '/draft',
            {
              baseRevision,
              title: '会员满额礼',
              brief: '当前版本 ' + (baseRevision + 1),
              document: contracts.template('reward'),
            },
            owner,
            'PUT',
          )
        await update(1)
        await click('刷新活动')
        await table.getByText('V2').waitFor()
        await click('提交审批')
        await send(path + '/submissions', { revision: 2 })
        await click('确认提交')
        await dialog.getByRole('alert').filter({ hasText: '状态已变化' }).waitFor()
        await page.keyboard.press('Escape')
        await table.getByText('待审批').waitFor()

        // V2 仍在待审列表首位，V3 才是本次要查看的驳回记录。
        await update(2)
        const rejected = await send(path + '/submissions', { revision: 3 })
        await send(
          '/approvals/' + rejected.id + '/decision',
          { decision: 'REJECTED', comment: '请核对新门槛' },
          reviewer,
        )
        await click('刷新活动')
        await table.getByText('已驳回').waitFor()
        assert.equal(await table.getByRole('button', { name: '删除' }).count(), 0)
        await click('查看驳回原因')
        await dialog.getByText('请核对新门槛').waitFor()
        await page.keyboard.press('Escape')
        await click('修改活动')
        await page.locator('#brief').fill('实付满 100 元')
        await click('保存草稿')
        await table.getByText('V4').waitFor()
        await click('提交审批')
        await click('确认提交')
        await table.getByText('待审批').waitFor()
        const approvals = await send('/approvals')
        assert.equal(approvals.length, 3)
        const approved = approvals.find((a) => a.revision === 4)
        await send(
          '/approvals/' + approved.id + '/decision',
          { decision: 'APPROVED' },
          reviewer,
        )
        await click('刷新活动')
        await table.getByText('待发布').waitFor()
        await click('查看详情')
        await page.getByText('送审快照 · 修订 4').waitFor()
        await click('工作台')
        await click('发布活动')
        await click('取消')
        assert.deepEqual(await send(path + '/releases'), [])
        await click('发布活动')
        await click('确认发布')
        await table.getByText('已发布').waitFor()
        assert.deepEqual(
          (await send(path + '/releases')).map((r) => r.approvalId),
          [approved.id],
        )
        await click('修改活动')
        await page.locator('#brief').fill('实付满 120 元')
        await click('保存草稿')
        await table.getByText('V5').waitFor()
        await table.getByText('草稿').waitFor()
        await table.getByText('V4').waitFor()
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
        await page.route(
          '**/api/workflows?includeStatus=1&includeActions=1',
          (route) => route.abort(),
          {
            times: 1,
          },
        )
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
        const actions = {
          草稿: ['编辑', '编排流程', '提交审批'],
          待审批: ['查看详情', '查看审批进度'],
          已驳回: ['查看驳回原因', '修改活动', '删除'],
          待发布: ['查看详情', '发布活动', '删除'],
          已发布: ['查看详情', '修改活动', '版本历史'],
        }
        for (const [title, status] of cases) {
          const cells = rows.filter({ hasText: title }).getByRole('cell')
          assert.equal(await cells.nth(1).textContent(), status)
          assert.equal(await cells.nth(2).textContent(), status === '草稿' ? 'V2' : 'V1')
          assert.equal(
            await cells.nth(3).textContent(),
            ['草稿', '已发布'].includes(status) ? 'V1' : '—',
          )
          assert.deepEqual(
            await cells.last().getByRole('button').allTextContents(),
            actions[status],
          )
        }
        assert.equal(await page.getByText('待我审批', { exact: true }).count(), 0)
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
        for (const label of ['草稿', 'V2', 'V1', '编辑', '提交审批', '编排流程']) {
          assert.ok(await rows.getByText(label, { exact: true }).isVisible(), label)
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        const submit = rows.getByRole('button', { name: '提交审批', exact: true })
        await submit.press('Enter')
        await page.getByRole('dialog').getByRole('button', { name: '取消' }).click()
        assert.ok(await submit.evaluate((button) => button === document.activeElement))
        assert.equal((await send('/approvals')).length, cases.length)
        assert.equal(await search.inputValue(), '仅限周年')
        await rows.filter({ hasText: '会员周年庆' }).getByText('编排流程').click()
        await page.getByText('修订 2 · 已保存').waitFor()
      } finally {
        await browser.close()
      }
    },
    fileURLToPath(new URL('../apps/web/dist', import.meta.url)),
  )
})

test('删除整场营销活动前核对版本，冲突后刷新，保留筛选和历史记录', async (t) => {
  await withHttp(
    t,
    async (ctx) => {
      const { api, token } = await fixture(ctx)
      const draft = { title: '重复创建的会员活动', brief: '测试' }
      const { id } = await api('/workflows', draft)
      const other = await api('/workflows', { title: '其他活动', brief: '' })
      const path = '/workflows/' + id
      const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
      try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
        page.setDefaultTimeout(5000)
        const url = new URL('/', ctx.base).href
        const [name, value] = token.split('=')
        await page.context().addCookies([{ url, name, value }])
        const requests = []
        page.on('request', (r) => {
          if (r.method() === 'DELETE') requests.push([r.url(), r.postDataJSON()])
        })
        await page.goto(url)
        const table = page.getByRole('table', { name: '我的营销活动' })
        const sort = table.getByRole('columnheader', { name: '更新时间' })
        const filter = page.getByLabel('筛选活动状态')
        const search = page.getByLabel('搜索营销活动')
        await sort.getByRole('button').click()
        await filter.selectOption({ label: '草稿' })
        await search.fill('会员')
        const remove = table.getByRole('button', { name: '删除', exact: true })
        const dialog = page.getByRole('dialog', { name: '删除营销活动？' })
        const confirm = dialog.getByRole('button', { name: '确认删除' })
        assert.ok(
          await remove.evaluate(
            (el) =>
              el.getBoundingClientRect().right <=
              el.closest('td').getBoundingClientRect().right,
          ),
        )
        await remove.press('Enter')
        await dialog.getByText(/重复创建的会员活动.*V1/).waitFor()
        await dialog.getByText(/整个活动.*无法.*恢复/).waitFor()
        await dialog.getByRole('button', { name: '取消' }).click()
        assert.ok(await remove.evaluate((el) => el === document.activeElement))
        assert.deepEqual(requests, [])

        await remove.click()
        await api(path + '/draft', { ...draft, baseRevision: 1 }, 'PUT')
        await confirm.click()
        await page.getByText(/活动状态已变化/).waitFor()
        await table.getByText('V2').waitFor()
        await remove.click()
        await dialog.getByText(/重复创建的会员活动.*V2/).waitFor()
        await page.route(ctx.base + path, (route) => route.abort(), { times: 1 })
        await confirm.click()
        await dialog.getByRole('alert').filter({ hasText: '删除失败，请重试' }).waitFor()
        const gate = Promise.withResolvers()
        await page.route(ctx.base + path, async (route) => {
          await gate.promise
          await route.continue()
        })
        await confirm.click()
        try {
          const busy = dialog.getByRole('button', { name: '正在删除…' })
          await busy.waitFor()
          assert.ok(await busy.isDisabled())
          await page.keyboard.press('Escape')
          assert.ok(await dialog.isVisible())
        } finally {
          gate.resolve()
        }
        await page.getByText('没有匹配的营销活动').waitFor()
        await page.getByRole('heading', { name: /我的营销活动.*0 \/ 1/ }).waitFor()
        assert.equal(await search.inputValue(), '会员')
        assert.equal(await filter.inputValue(), 'DRAFT')
        assert.equal(await sort.getAttribute('aria-sort'), 'ascending')
        assert.deepEqual(requests, [
          [ctx.base + path, { revision: 1 }],
          [ctx.base + path, { revision: 2 }],
          [ctx.base + path, { revision: 2 }],
        ])
        await page.reload()
        await table.getByText('其他活动').waitFor()
        assert.equal(await table.getByText(draft.title).count(), 0)
        await remove.click()
        const result = await ctx.request(
          '/workflows/' + other.id,
          token,
          { revision: 1 },
          'DELETE',
        )
        assert.equal(result.status, 204)
        await confirm.click()
        await page.getByText(/活动已删除或无法访问/).waitFor()
        await page.getByText('还没有营销活动').waitFor()
        await page.goto(url + '#/activity')
        await page.getByText('删除营销活动', { exact: true }).first().waitFor()
      } finally {
        await browser.close()
      }
    },
    fileURLToPath(new URL('../apps/web/dist', import.meta.url)),
  )
})
