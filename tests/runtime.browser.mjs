import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { withHttp } from './http-fixture.mjs'
import { fixture, consumers } from './runtime-fixture.mjs'
import contracts from '../packages/contracts/dist/index.js'

test('X01 草稿仅开放仿真，发布事件断网续看，历史执行可回放、取消和恢复', async (t) => {
  await withHttp(
    t,
    async (ctx) => {
      const { base, cfg, db } = ctx
      const { api, draft, start, until } = await fixture(ctx)
      const doc = contracts.template('welcome')
      doc.definition.nodes.find((n) => n.type === 'delay').config = {
        duration: 4,
        unit: 'seconds',
      }
      const flow = await draft(doc)
      const reward = await draft()
      const approval = await api('/workflows/' + flow.id + '/submissions', { revision: 1 })
      const reviewer = await ctx.login('approver-b')
      const decision = await ctx.request('/approvals/' + approval.id + '/decision', reviewer, {
        decision: 'APPROVED',
      })
      assert.ok(decision.ok)
      await api('/workflows/' + flow.id + '/releases', { approvalId: approval.id, revision: 1 })
      const close = await consumers(ctx)
      let browser
      try {
        browser = await chromium.launch({
          executablePath: process.env.CHROMIUM_PATH || undefined,
        })
        const context = await browser.newContext({ viewport: { width: 1360, height: 850 } })
        const p = await context.newPage()
        p.setDefaultTimeout(8500)
        const errors = []
        p.on('pageerror', (e) => errors.push(e.message))
        const click = (name) => p.getByRole('button', { name, exact: true }).click()
        const status = (label) => p.locator('.runBadge').filter({ hasText: label }).waitFor()
        const openRun = async (run) => {
          await p.goto(new URL('/#/executions/' + run.id, base).href)
          await p.getByText('运行 ID · ' + run.id).waitFor()
        }
        const noDraftTest = async () => {
          assert.equal(
            await p
              .getByRole('button', { name: /测试运行|新建测试|启动执行|再次测试/ })
              .count(),
            0,
          )
        }
        await p.goto(new URL('/#/login', base).href)
        await p.locator('#email').fill('operator-a@flowpilot.test')
        await p.locator('#password').fill(cfg.DEMO_PASSWORD)
        await click('登录')
        await click('编排流程')
        await p.getByRole('button', { name: '仿真预检' }).waitFor()
        await noDraftTest()
        for (const suffix of ['/new', '/new/' + reward.id + '/1']) {
          await p.goto(new URL('/#/executions' + suffix, base).href)
          await p.reload()
          await p.getByRole('heading', { name: '执行中心' }).waitFor()
          await noDraftTest()
        }
        assert.equal((await db.query('SELECT * FROM executions')).length, 0)
        await click('发送演示事件')
        await p.getByLabel('已发布活动').selectOption(flow.id)
        await p.getByLabel('模拟用户').selectOption('U02')
        await click('发送事件')
        await status('等待中')
        await p.getByText(/发布演示 · 修订 1 · 用户 U02/).waitFor()
        const id = p.url().split('/').at(-1)
        await context.setOffline(true)
        await p.getByText('离线，等待重连').waitFor()
        const done = await until(id, 'SUCCEEDED')
        assert.equal(done.reason, '已发送提醒')
        await context.setOffline(false)
        await status('已完成')
        await p.reload()
        await status('已完成')
        await p.getByText('运行 ID · ' + id).waitFor()
        await noDraftTest()
        await p.getByText(/节点重试 0 次 · 模型 0 次 · 输入 0 \/ 输出 0 Token/).waitFor()
        assert.equal(await p.locator('.trace').count(), done.version + 1)
        assert.equal(await p.locator('.receipt').count(), 2)
        const before = await db.query(
          'SELECT * FROM demo_actions WHERE execution_id=$1 ORDER BY node_id',
          [id],
        )
        await click('只读回放')
        assert.equal(await p.locator('.receipt').count(), 0)
        await click('下一步')
        await click('下一步')
        assert.equal(await p.locator('.receipt').count(), 1)
        await click('退出回放')
        assert.deepEqual(
          await db.query('SELECT * FROM demo_actions WHERE execution_id=$1 ORDER BY node_id', [
            id,
          ]),
          before,
        )
        assert.equal((await db.query('SELECT * FROM executions')).length, 1)
        await p.setViewportSize({ width: 1280, height: 800 })
        assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        await p.locator('.top nav').getByText('执行中心').click()
        await p.locator('.runs .row').waitFor()
        await noDraftTest()
        await openRun(await start(flow, { type: 'user.registered', userId: 'U04' }))
        await status('等待中')
        await click('取消执行')
        await status('已取消')
        await noDraftTest()
        await p.setViewportSize({ width: 1360, height: 850 })
        await api(
          '/demo/inventory',
          {
            workflowId: reward.id,
            template: '通用满减券',
            remaining: 1,
          },
          'PUT',
        )
        const stock = async () =>
          (await api('/demo')).inventory.find((i) => i.workflowId === reward.id).remaining
        assert.equal(await stock(), 1)
        await openRun(await start(reward, { fault: 'coupon-response-lost' }))
        await status('已完成')
        assert.equal(await stock(), 0)
        assert.equal(await p.locator('.receipt').count(), 1)
        assert.equal(await p.locator('.trace b').filter({ hasText: '发放优惠券' }).count(), 2)
        await noDraftTest()
        await p.goto(new URL('/#/executions/published/' + reward.id, base).href)
        await p.getByText('指定的已发布活动不可用，请重新选择。').waitFor()
        assert.equal(await p.getByLabel('已发布活动').inputValue(), '')
        const send = p.getByRole('button', { name: '发送事件' })
        assert(await send.isDisabled())
        await p.getByLabel('已发布活动').selectOption(flow.id)
        await send.and(p.locator(':enabled')).waitFor()
        const failed = await start(flow, {
          type: 'user.registered',
          userId: 'U05',
          fault: 'points-down',
        })
        await openRun(failed)
        await status('等待中')
        await click('为该用户模拟支付 100 元')
        await status('执行失败')
        await noDraftTest()
        await click('修复并恢复')
        await status('已完成')
        assert.equal(await p.locator('.trace b').filter({ hasText: '手动恢复' }).count(), 1)
        assert.deepEqual(
          (await api('/executions/' + failed.id)).actions.map((a) => a.kind),
          ['coupon', 'points'],
        )
        assert.equal((await db.query('SELECT * FROM executions')).length, 4)
        assert.deepEqual(errors, [])
      } finally {
        await Promise.all([browser?.close(), close()])
      }
    },
    fileURLToPath(new URL('../apps/web/dist', import.meta.url)),
  )
})
