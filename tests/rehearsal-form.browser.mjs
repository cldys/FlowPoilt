import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { withHttp } from './http-fixture.mjs'
import { saveRewardWithHistory } from '../delivery/workspace-demo.mjs'

test('从历史场景编辑跨日复购，定位金额和时间错误，区分零奖励与观察，修改输入后重新核对', async (t) => {
  await withHttp(
    t,
    async ({ base, cfg }) => {
      const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
      try {
        const page = await browser.newPage({
          viewport: { width: 1280, height: 800 },
          timezoneId: 'UTC',
        })
        page.setDefaultTimeout(5500)
        const errors = []
        page.on('pageerror', (e) => errors.push(e.message))
        const click = (name) => page.getByRole('button', { name, exact: true }).click()
        await page.goto(new URL('/#/login', base).href)
        await page.locator('#email').fill('operator-a@flowpilot.test')
        await page.locator('#password').fill(cfg.DEMO_PASSWORD)
        await click('登录')
        await page.locator('.examples button').filter({ hasText: '会员满额礼' }).click()
        await saveRewardWithHistory(page)
        await click('活动预演')
        await click('继续查看场景')
        await click('编辑 恰好满额')
        const dialog = page.getByRole('dialog', { name: '编辑场景' })
        const event = (i) => dialog.getByRole('group', { name: '事件 ' + i, exact: true })
        const one = event(1)
        const two = event(2)
        const name = '会员跨日复购'
        await dialog.getByLabel('场景名称').fill(name)
        await dialog.getByLabel('检查目的').fill('次日再次达标不发券')
        await dialog.getByLabel('预演起点').fill('2026-12-16T09:59:59')
        await dialog.getByLabel('初始库存').fill('1')
        await dialog.getByLabel('会员等级').fill('2')
        await click('添加历史订单')
        const history = dialog.getByRole('group', { name: '历史订单 1' })
        await history.getByLabel('支付时间').fill('2026-12-15T08:59:59')
        await history.getByLabel('实付').fill('0.01')
        const paid = one.getByLabel('实付')
        const at = one.getByLabel('发生时间')
        await at.fill('2026-12-16T10:00:01')
        await paid.fill('149.999')
        await click('保存场景')
        await dialog.getByRole('alert').filter({ hasText: '两位小数' }).waitFor()
        assert.ok(await paid.evaluate((e) => e === document.activeElement))
        await paid.fill('149.99')
        await at.fill('2026-12-16T09:59:58')
        await click('保存场景')
        await dialog.getByRole('alert').filter({ hasText: '早于起点' }).waitFor()
        assert.ok(await at.evaluate((e) => e === document.activeElement))
        await at.fill('2026-12-16T10:00:01')
        await click('添加事件')
        await two.getByLabel('发生时间').fill('2026-12-17T10:00:00')
        await two.getByLabel('实付').fill('150.01')
        await one.getByLabel('设定预期').check()
        await one.getByLabel('券面额').fill('20')
        await one.getByText('动作顺序与时刻').click()
        await click('添加动作')
        await one.getByLabel('动作时刻').fill('2026-12-16T10:00:01')
        await click('保存场景')
        await dialog.getByRole('alert').filter({ hasText: '预期' }).waitFor()
        await two.getByLabel('设定预期').check()
        const save = async () => {
          const result = page.waitForResponse(
            (r) => r.url() === base + '/rehearsals/sets' && r.request().method() === 'POST',
          )
          await click('保存场景')
          const response = await result
          assert.ok(response.ok(), await response.text())
          await dialog.waitFor({ state: 'hidden' })
          return (await response.json()).scenes.find((s) => s.name === name)
        }
        const scene = await save()
        const { initialState, events, expected } = scene.sample
        assert.equal(initialState.openingStock, 1)
        assert.equal(initialState.users[0].level, 2)
        assert.equal(initialState.orders[0].paidAmountFen, 1)
        assert.deepEqual(
          events.map((e) => e.paidAmountFen),
          [14999, 15001],
        )
        assert.equal(events[0].userId, events[1].userId)
        assert.equal(new Date(events[0].occurredAt).toISOString(), '2026-12-16T02:00:01.000Z')
        assert.deepEqual(
          expected.map((e) => e.couponsFen),
          [[2000], []],
        )
        assert.equal(expected[0].actions[0].kind, 'coupon')
        assert.equal(Date.parse(expected[0].actions[0].at), Date.parse(events[0].occurredAt))
        assert.equal(expected[1].points, 0)
        assert.equal(expected[1].sms, 0)

        await page.setViewportSize({ width: 1440, height: 960 })
        await click('编辑 ' + name)
        await paid.fill('100.01')
        const confirm = dialog.getByLabel('我已重新核对预期')
        await confirm.waitFor()
        await confirm.check()
        await paid.fill('100.02')
        assert.equal(await confirm.isChecked(), false)
        await click('保存场景')
        assert.ok(await dialog.isVisible())
        await confirm.check()
        const edited = await save()
        assert.equal(edited.id, scene.id)
        assert.equal(edited.sample.events[0].paidAmountFen, 10002)
        assert.deepEqual(edited.sample.expected, expected)
        await click('编辑 ' + name)
        await one.getByLabel('设定预期').uncheck()
        await two.getByLabel('设定预期').uncheck()
        assert.equal((await save()).sample.expected, undefined)

        await click('编辑 ' + name)
        await click('添加用户')
        await dialog.getByLabel('用户姓名').last().fill('访客乙')
        await two.getByLabel('参与用户').selectOption({ index: 1 })
        await click('添加事件')
        await event(3).getByLabel('事件类型').selectOption('user.login')
        assert.equal(await event(3).getByLabel('设定预期').count(), 0)
        await one.getByLabel('设定预期').check()
        await two.getByLabel('设定预期').check()
        await two.getByLabel('预期积分').fill('100')
        await two.getByLabel('短信条数').fill('1')
        await two.getByText('动作顺序与时刻').click()
        await two.getByRole('button', { name: '添加动作' }).click()
        await two.getByRole('button', { name: '添加动作' }).click()
        await two.getByLabel('动作类型').first().selectOption('sms')
        await two.getByLabel('动作类型').last().selectOption('points')
        await two.getByRole('button', { name: '上移动作 2' }).click()
        const more = (await save()).sample
        assert.equal(more.events[1].userId, more.initialState.users[1].userId)
        assert.equal(more.initialState.users[1].name, '访客乙')
        assert.equal(more.events[2].type, 'user.login')
        assert.equal(more.expected.length, 2)
        assert.deepEqual(more.expected[1].actions, [{ kind: 'points' }, { kind: 'sms' }])

        await click('编辑 ' + name)
        await page.keyboard.press('Escape')
        await dialog.waitFor({ state: 'hidden' })
        assert.ok(
          await page
            .getByRole('button', { name: '编辑 ' + name })
            .evaluate((e) => e === document.activeElement),
        )
        assert.deepEqual(errors, [])
      } finally {
        await browser.close()
      }
    },
    fileURLToPath(new URL('../apps/web/dist', import.meta.url)),
  )
})
