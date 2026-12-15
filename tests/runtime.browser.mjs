import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { withHttp } from './http-fixture.mjs'
import { fixture, consumers } from './runtime-fixture.mjs'
import contracts from '../packages/contracts/dist/index.js'

test('X01 真实浏览器等待中断网，恢复后补齐不重复的轨迹，回放不触发动作', async (t) => {
  await withHttp(
    t,
    async (ctx) => {
      const { base, cfg, db } = ctx
      const { draft, until } = await fixture(ctx)
      const doc = contracts.template('welcome')
      doc.definition.nodes.find((n) => n.type === 'delay').config = {
        duration: 4,
        unit: 'seconds',
      }
      const flow = await draft(doc)
      const close = await consumers(ctx)
      const browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH || undefined,
      })
      try {
        const context = await browser.newContext({ viewport: { width: 1360, height: 850 } })
        const p = await context.newPage()
        p.setDefaultTimeout(8500)
        const errors = []
        p.on('pageerror', (e) => errors.push(e.message))
        const click = (name) => p.getByRole('button', { name, exact: true }).click()
        const status = (label) => p.locator('.runBadge').filter({ hasText: label }).waitFor()
        await p.goto(new URL('/#/login', base).href)
        await p.locator('#email').fill('operator-a@flowpilot.test')
        await p.locator('#password').fill(cfg.DEMO_PASSWORD)
        await click('登录')
        await click('编排流程')
        await click('测试运行')
        await p.getByLabel('模拟用户').selectOption('U02')
        await click('启动执行')
        await status('等待中')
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
        await p.setViewportSize({ width: 390, height: 844 })
        assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        await p.locator('.top nav').getByText('执行中心').click()
        await p.locator('.runs .row').waitFor()
        await click('新建测试')
        await p.getByLabel('流程草稿').selectOption(flow.id)
        await p.getByLabel('模拟用户').selectOption('U04')
        await click('启动执行')
        await status('等待中')
        await click('取消执行')
        await status('已取消')
        const reward = await draft()
        await p.setViewportSize({ width: 1360, height: 850 })
        await p.goto(new URL('/#/executions/new/' + reward.id + '/1', base).href)
        await p.reload()
        await p.getByLabel('实付金额（元）').fill('100.00')
        await click('调整')
        await p.getByLabel('模拟库存').fill('1')
        await click('确认')
        await p.getByText('库存 1 张', { exact: false }).waitFor()
        await p.getByLabel('模拟故障').selectOption('coupon-response-lost')
        await click('启动执行')
        await status('已完成')
        assert.equal(await p.locator('.receipt').count(), 1)
        assert.equal(await p.locator('.trace b').filter({ hasText: '发放优惠券' }).count(), 2)
        await p.goto(new URL('/#/executions/new/' + id + '/1', base).href)
        await p.getByText('指定的草稿或修订不可用，请重新选择流程。').waitFor()
        assert.equal(await p.getByLabel('流程草稿').inputValue(), '')
        assert(await p.getByRole('button', { name: '启动执行' }).isDisabled())
        await p.getByLabel('流程草稿').selectOption(reward.id)
        await p.getByRole('button', { name: '启动执行' }).and(p.locator(':enabled')).waitFor()
        assert.deepEqual(errors, [])
      } finally {
        await browser.close()
        await close()
      }
    },
    fileURLToPath(new URL('../apps/web/dist', import.meta.url)),
  )
})
