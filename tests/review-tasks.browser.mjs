import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import contracts from '../packages/contracts/dist/index.js'
import { withHttp } from './http-fixture.mjs'

const assets = fileURLToPath(new URL('../apps/web/dist', import.meta.url))
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const rule = { brief: '会员单笔实付满 100 元', document: contracts.template('reward') }

function reviewWorkspace(t, account, run) {
  return withHttp(
    t,
    async ({ base, request, login, db }) => {
      const owner = await login('operator-a')
      const user = await login(account)
      const send = async (path, body, cookie = owner, method) => {
        const response = await request(path, cookie, body, method)
        assert.ok(response.ok, path + ' ' + response.status)
        return response.json()
      }
      const { id } = await send('/workflows', { ...rule, title: '周年满额礼' })
      const path = '/workflows/' + id
      const first = await send(path + '/submissions', { revision: 1 })
      const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
      try {
        const page = await browser.newPage({ viewport: { width: 1024, height: 768 } })
        page.setDefaultTimeout(5000)
        const url = new URL('/', base).href
        const [name, value] = user.split('=')
        await page.context().addCookies([{ url, name, value }])
        const drafts = []
        page.on('request', (req) => {
          const pathname = new URL(req.url()).pathname
          if (pathname.startsWith('/api/workflows')) drafts.push(pathname)
        })
        const tasks = page.getByRole('region', { name: '审批任务' })
        await run({ page, url, send, user, path, first, tasks, drafts, db, login })
        assert.ok(!drafts.includes('/api' + path), '审批快照不应读取他人草稿')
      } finally {
        await browser.close()
      }
    },
    assets,
  )
}

test('审批人重试后选中同活动的非首条申请，只处理该版本，已处理记录只读', async (t) => {
  await reviewWorkspace(
    t,
    'approver-b',
    async ({ page, url, send, path, first, tasks, drafts }) => {
      await send(
        path + '/draft',
        { ...rule, baseRevision: 1, title: '新版满额礼' },
        undefined,
        'PUT',
      )
      const second = await send(path + '/submissions', { revision: 2 })
      const gate = Promise.withResolvers()
      await page.route('**/api/approvals', (route) => gate.promise.then(() => route.abort()), {
        times: 1,
      })
      await page.goto(url)
      try {
        await page.getByRole('heading', { name: '营销工作台' }).waitFor()
        await tasks.getByText('正在加载审批任务…').waitFor()
      } finally {
        gate.resolve()
      }
      await tasks.getByRole('button', { name: /重试/ }).click()
      const rows = tasks.locator('tbody tr')
      await rows.nth(1).waitFor()
      assert.equal(await button(tasks, '待我审批').getAttribute('aria-pressed'), 'true')
      assert.equal(
        await page.getByText(/从模板开始|新建草稿|我的营销活动|编排流程|执行中心/).count(),
        0,
      )
      const cells = await rows.nth(1).getByRole('cell').allTextContents()
      assert.deepEqual(cells.slice(0, 4), ['周年满额礼', '运营甲', 'V1', '待审批'])
      assert.ok(await rows.nth(1).locator('time').getAttribute('datetime'))
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await button(tasks, '已处理').press('Enter')
      await tasks.getByText('暂无已处理的申请').waitFor()
      await button(tasks, '待我审批').click()
      await button(rows.nth(1), '去审批').click()
      const snapshot = page.getByRole('article')
      await snapshot.getByText('送审快照 · 修订 1').waitFor()
      assert.equal(new URL(page.url()).hash, '#/approvals/review/' + first.id)
      await button(page, '待我审批').click()
      await snapshot.getByText('送审快照 · 修订 1').waitFor()
      await button(page, '已处理').click()
      await page.getByText('暂无已处理的申请').waitFor()
      await button(page, '待我审批').click()
      await page.getByRole('button', { name: /新版满额礼/ }).click()
      await snapshot.getByText('送审快照 · 修订 2').waitFor()
      await page.goto(url + '#/approvals/review/' + first.id)
      await snapshot.getByText('送审快照 · 修订 1').waitFor()
      await page.getByRole('button', { name: /新版满额礼/ }).click()
      await snapshot.getByText('送审快照 · 修订 2').waitFor()
      await page.reload()
      await snapshot.getByText('送审快照 · 修订 2').waitFor()
      await page.getByRole('button', { name: /周年满额礼/ }).click()
      await snapshot.getByText('送审快照 · 修订 1').waitFor()
      await button(snapshot, '通过审批').click()
      await snapshot.getByText('已通过', { exact: true }).waitFor()
      assert.equal((await send('/approvals/' + first.id)).status, 'APPROVED')
      assert.equal((await send('/approvals/' + second.id)).status, 'PENDING')
      await button(page, '工作台').click()
      await tasks.getByText('新版满额礼').waitFor()
      assert.equal(await rows.count(), 1)
      await button(tasks, '已处理').click()
      await tasks.getByText('已通过').waitFor()
      assert.equal(await button(tasks, '去审批').count(), 0)
      await button(tasks, '查看详情').click()
      await snapshot.getByText('送审快照 · 修订 1').waitFor()
      assert.equal(await snapshot.getByRole('button', { name: /通过审批|驳回/ }).count(), 0)
      await page.goto(url + '#/approvals/review/00000000-0000-4000-8000-000000000000')
      await page.getByRole('alert').filter({ hasText: '未找到指定的审批申请' }).waitFor()
      assert.equal(await snapshot.count(), 0)
      await button(page, '审批中心').click()
      await snapshot.getByText('送审快照 · 修订 2').waitFor()
      await button(page, '待我审批').click()
      await page.getByRole('button', { name: /新版满额礼/ }).click()
      await button(snapshot, '通过审批').click()
      await snapshot.getByText('已通过', { exact: true }).waitFor()
      await button(page, '待我审批').click()
      await page.getByText('暂无申请').waitFor()
      assert.equal(await page.getByRole('alert').count(), 0)
      assert.deepEqual(drafts, [])
    },
  )
})

test('管理员可管理自己的活动，审批任务只列出他人的申请', async (t) => {
  await reviewWorkspace(t, 'admin', async ({ page, url, send, user, tasks }) => {
    const own = await send('/workflows', { ...rule, title: '管理员活动' }, user)
    await send('/workflows/' + own.id + '/submissions', { revision: 1 }, user)
    await page.goto(url)
    const campaigns = page.getByRole('table', { name: '我的营销活动' })
    await campaigns.getByText('管理员活动').waitFor()
    await button(page, '新建草稿').waitFor()
    await tasks.getByText('周年满额礼').waitFor()
    assert.equal(await tasks.getByText('管理员活动').count(), 0)
    assert.equal(await campaigns.getByText('周年满额礼').count(), 0)
    assert.equal(await button(page, '去审批').count(), 1)
    await button(tasks, '去审批').click()
    const snapshot = page.getByRole('article')
    await snapshot.getByRole('heading', { name: '周年满额礼' }).waitFor()
    await button(page, '我的申请').click()
    await snapshot.getByRole('heading', { name: '管理员活动' }).waitFor()
    assert.equal(await button(snapshot, '通过审批').count(), 0)
    assert.equal(await button(snapshot, '操作时间线').count(), 0)
    await button(page, '待我审批').click()
    await snapshot.getByLabel('审批意见').fill('请核对规则')
    await button(snapshot, '驳回').click()
    await snapshot.getByText('已驳回', { exact: true }).waitFor()
    await page.getByRole('button', { name: /个人菜单/ }).click()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await page.getByRole('heading', { name: '审批角色管理' }).waitFor()
    await button(page, '撤销角色').first().waitFor()
    await button(page, '工作台').click()
    await tasks.getByText('暂无待我审批的申请').waitFor()
    await button(tasks, '已处理').click()
    await tasks.getByText('已驳回').waitFor()
    await button(tasks, '查看详情').waitFor()
    assert.equal(await tasks.getByText('管理员活动').count(), 0)
    await button(tasks, '待我审批').click()
    const next = await send('/workflows', { ...rule, title: '新申请' })
    await send('/workflows/' + next.id + '/submissions', { revision: 1 })
    await button(tasks, '刷新审批任务').click()
    await tasks.getByText('新申请').waitFor()
  })
})

test('双角色账户撤销审批权限后，刷新身份时立即关闭他人的送审材料', async (t) => {
  await reviewWorkspace(
    t,
    'operator-d',
    async ({ page, url, send, user, db, login, first }) => {
      const { id } = await send('/me', undefined, user)
      await db.query("INSERT INTO user_roles(user_id, role_code) VALUES ($1,'approver')", [id])
      await page.clock.install()
      await page.goto(url + '#/approvals/review/' + first.id)
      await button(page, '查看流程').click()
      await page.locator('.react-flow__node').first().waitFor()
      await send('/approvers/' + id + '/revoke', {}, await login('admin'))
      const refresh = page.waitForResponse((r) => r.url().endsWith('/api/me'))
      await page.clock.fastForward(61000)
      assert.ok(!(await (await refresh).json()).permissions.includes('approval:review'))
      await page.getByRole('heading', { name: /我的申请/ }).waitFor()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      assert.equal(await page.getByText('周年满额礼').count(), 0)
      assert.equal(await button(page, '查看流程').count(), 0)
    },
  )
})

test('审批详情加载后断网仍可查看送审流程并保留意见', async (t) => {
  await reviewWorkspace(t, 'approver-b', async ({ page, url, first }) => {
    await page.goto(url + '#/approvals/review/' + first.id)
    const comment = page.getByLabel('审批意见')
    await comment.fill('请核实限领时间')
    await page.route('**/*', (route) => route.abort())
    await button(page, '查看流程').click()
    const dialog = page.getByRole('dialog', { name: '送审材料' })
    await dialog.locator('.react-flow__node').first().waitFor()
    await button(dialog, '关闭').click()
    assert.equal(await comment.inputValue(), '请核实限领时间')
  })
})
