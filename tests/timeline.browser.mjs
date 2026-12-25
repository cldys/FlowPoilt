import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import contracts from '../packages/contracts/dist/index.js'
import { withHttp } from './http-fixture.mjs'

const assets = fileURLToPath(new URL('../apps/web/dist', import.meta.url))
async function scenario(t, run) {
  await withHttp(
    t,
    async ({ base, db, login, request }) => {
      const owner = await login('operator-a')
      const reviewer = await login('approver-b')
      async function send(path, body, cookie = owner, method) {
        const res = await request(path, cookie, body, method)
        assert.ok(res.ok, path + ' ' + res.status)
        return res.json()
      }
      const title = '新春会员满额礼'
      const { id } = await send('/workflows', {
        title,
        brief: '第一版',
        document: contracts.template('reward'),
      })
      const path = '/workflows/' + id
      const update = (baseRevision) =>
        send(
          path + '/draft',
          { title, brief: '活动规则修订 ' + (baseRevision + 1), baseRevision },
          owner,
          'PUT',
        )
      const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
      const errors = []
      const open = async (cookie = owner, route = '') => {
        const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
        page.on('pageerror', (err) => errors.push(err.message))
        page.setDefaultTimeout(6000)
        const url = new URL('/', base).href
        const [name, value] = cookie.split('=')
        await page.context().addCookies([{ url, name, value }])
        await page.goto(url + route)
        return page
      }
      try {
        await run({ db, id, path, reviewer, send, update, open })
        assert.deepEqual(errors, [])
      } finally {
        await browser.close()
      }
    },
    assets,
  )
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
const timeline = (page) => page.getByRole('region', { name: '活动操作时间线' })

test('时间线贯穿草稿、驳回、修改、批准、发布和恢复，审批人仅看快照', async (t) => {
  await scenario(t, async ({ db, path, reviewer, send, update, open }) => {
    const page = await open()
    const panel = timeline(page)
    const click = (label) => button(page, label).click()
    await click('编辑')
    await page.getByRole('dialog').waitFor()
    assert.equal(await button(page, '操作时间线').count(), 1, '已有草稿可查看时间线')
    await click('操作时间线')
    await panel.getByText('创建草稿').waitFor()
    assert.match(await panel.innerText(), /运营甲/)
    await click('取消')
    const first = await send(path + '/submissions', { revision: 1 })
    const decide = (id, decision, comment) =>
      send('/approvals/' + id + '/decision', { decision, comment }, reviewer)
    await decide(first.id, 'REJECTED', '请更明确地说明限领周期')
    await click('刷新活动')
    await click('查看驳回原因')
    await click('操作时间线')
    await panel.getByText('请更明确地说明限领周期').waitFor()
    await page.keyboard.press('Escape')
    await update(1)
    const second = await send(path + '/submissions', { revision: 2 })
    await decide(second.id, 'APPROVED', '已核对限领周期')
    await click('刷新活动')
    await page.getByRole('table').getByText('待发布').waitFor()
    await click('查看详情')
    await click('操作时间线')
    await panel.getByText('已核对限领周期').waitFor()
    assert.ok(
      await panel.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
      '展开详情后能看见时间线的滚动区域',
    )
    await click('发布修订 2')
    await panel.getByText('发布活动').waitFor()
    await page.getByText('发布历史 · 1').click()
    page.once('dialog', (dialog) => dialog.accept())
    await click('恢复修订 2')
    await panel.getByText('恢复为草稿').waitFor()
    const events = panel.getByRole('listitem')
    const text = await events.allTextContents()
    assert.equal(text.length, 8)
    for (const [i, pattern] of [
      /恢复为草稿.*V2.*V3.*运营甲/,
      /发布活动.*V2.*运营甲/,
      /审批通过.*V2.*审批乙.*已核对限领周期/,
      /提交审批.*V2.*运营甲/,
      /修改草稿.*V2.*运营甲/,
      /审批驳回.*V1.*审批乙.*请更明确地说明限领周期/,
      /提交审批.*V1.*运营甲/,
      /创建草稿.*V1.*运营甲/,
    ].entries())
      assert.match(text[i], pattern)
    assert.equal(await events.locator('time[datetime]').count(), 8)
    assert.equal(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth), true)
    const [flow] = await db.query('SELECT revision, published_revision FROM workflows')
    assert.deepEqual(flow, { revision: 3, published_revision: 2 })
    const other = await open(reviewer, '#/approvals/review/' + second.id)
    await other.getByText('已核对限领周期').waitFor()
    assert.equal(await button(other, '操作时间线').count(), 0)
    await click('工作台')
    await click('编辑')
    await click('操作时间线')
    await panel.getByText('恢复为草稿').waitFor()
    assert.equal(await events.count(), 8)
  })
})

test('时间线可重试和翻页，收起再开重新读取，不提交草稿', async (t) => {
  await scenario(t, async ({ open, update, db, path }) => {
    for (let i = 1; i <= 20; i++) await update(i)
    const count = async () => (await db.query('SELECT id FROM audit_events')).length
    const before = await count()
    const page = await open()
    await page.setViewportSize({ width: 1024, height: 768 })
    let calls = 0
    const ready = Promise.withResolvers()
    await page.route('**/api' + path + '/timeline*', async (route) => {
      const n = ++calls
      if (n === 1) await ready.promise
      if (n === 1 || n === 3) return route.fulfill({ status: 503 })
      if (n === 5) return route.fulfill({ json: { items: [], nextCursor: null } })
      return route.continue()
    })
    await button(page, '编辑').click()
    await page.getByRole('dialog').waitFor()
    const toggle = button(page, '操作时间线')
    assert.equal(await toggle.count(), 1)
    assert.equal(calls, 0)
    const panel = timeline(page)
    const items = panel.getByRole('listitem')
    await toggle.focus()
    await page.keyboard.press('Enter')
    try {
      await panel.getByText('正在读取操作记录…').waitFor()
    } finally {
      ready.resolve()
    }
    await button(panel, '重试').click()
    await panel.getByRole('listitem').first().waitFor()
    await toggle.focus()
    await page.keyboard.press('Tab')
    assert.ok(await panel.evaluate((el) => el === document.activeElement))
    await page.keyboard.press('End')
    await page.waitForFunction(() => document.activeElement.scrollTop > 0)
    await button(panel, '加载更早记录').click()
    await panel.getByRole('alert').waitFor()
    assert.equal(await items.count(), 20)
    await button(panel, '重试').click()
    await panel.getByText('创建草稿').waitFor()
    assert.equal(await items.count(), 21)
    assert.equal(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth), true)
    await toggle.click()
    await toggle.click()
    await panel.getByText('暂无操作记录').waitFor()
    assert.equal(await count(), before)
    assert.equal(calls, 5)
  })
})

test('时间线首屏读取慢于发布时，迟到的旧结果不能覆盖发布记录', async (t) => {
  await scenario(t, async ({ open, path, send, reviewer }) => {
    const a = await send(path + '/submissions', { revision: 1 })
    await send('/approvals/' + a.id + '/decision', { decision: 'APPROVED' }, reviewer)
    const page = await open()
    await button(page, '查看详情').click()
    const captured = Promise.withResolvers()
    const release = Promise.withResolvers()
    await page.route(
      '**/api' + path + '/timeline',
      async (route) => {
        const response = await route.fetch()
        captured.resolve()
        await release.promise
        await route.fulfill({ response })
      },
      { times: 1 },
    )
    await button(page, '操作时间线').click()
    try {
      await captured.promise
      await button(page, '发布修订 1').click()
      await page.getByText('当前生效 · 修订 1').waitFor()
    } finally {
      release.resolve()
    }
    await timeline(page).getByText('发布活动').waitFor()
  })
})

test('翻页时失去权限，重试遇到网络故障也不能重新显示旧记录', async (t) => {
  await scenario(t, async ({ open, path, update }) => {
    for (let i = 1; i <= 20; i++) await update(i)
    const page = await open()
    let calls = 0
    await page.route('**/api' + path + '/timeline*', async (route) => {
      if (++calls === 2) return route.fulfill({ status: 403 })
      if (calls === 3) return route.fulfill({ status: 503 })
      return route.continue()
    })
    await button(page, '编辑').click()
    await button(page, '操作时间线').click()
    const panel = timeline(page)
    const items = panel.getByRole('listitem')
    await button(panel, '加载更早记录').click()
    await panel.getByText(/请检查权限/).waitFor()
    assert.equal(await items.count(), 0)
    await button(panel, '重试').click()
    await panel.getByText(/暂时无法读取/).waitFor()
    assert.equal(await items.count(), 0)
    await button(panel, '重试').click()
    await button(panel, '加载更早记录').waitFor()
    assert.equal(await items.count(), 20)
  })
})
