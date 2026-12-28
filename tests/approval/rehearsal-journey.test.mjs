import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { withHttp } from '../http-fixture.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const see = (page, text) => page.getByText(text, { exact: true }).waitFor()

// Browser.newPage gives each role its own cookies and authenticated session.
async function login(browser, base, account, password) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.setDefaultTimeout(10000)
  await page.goto(new URL(base).origin)
  await page.locator('#email').fill(account + '@flowpilot.test')
  await page.locator('#password').fill(password)
  await button(page, '登录').click()
  return page
}

for (const [revision, expected] of [
  [1, '会员满额礼 · 整组 6 个场景，0 个不符'],
  [2, '会员满额礼 · 整组 6 个场景，2 个不符'],
  [3, '送审时没有匹配当前规则和流程的整组预演报告'],
]) {
  test('运营从工作台送审，审批人打开待办查看' + expected, async (t) => {
    await withHttp(
      t,
      async ({ base, cfg }) => {
        const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
        try {
          const page = await login(browser, base, 'operator-a', cfg.DEMO_PASSWORD)
          const click = (name) => button(page, name).click()
          await page.locator('.examples button').filter({ hasText: '会员满额礼' }).click()
          await click('保存并编排')
          if (revision !== 1) {
            await page.getByLabel('比较方式').last().selectOption('gt')
            await page.locator('.react-flow__node[data-id="coupon"]').click()
            await page.getByLabel('限领规则').selectOption('day')
            await click('保存')
            await see(page, '修订 2 · 已保存')
          }
          await click('活动预演')
          await click('生成测试场景')
          await click('开始预演')
          await see(page, revision === 1 ? '6 / 6 个场景符合预期' : '4 / 6 个场景符合预期')
          if (revision !== 1) await see(page, '2 个偏差')
          await click('返回工作台')
          if (revision === 3) {
            // The graph stays identical. Changing only the rule invalidates the report.
            await click('编辑')
            const rule = page.getByLabel('活动规则', { exact: true })
            await rule.fill((await rule.inputValue()).replace('100 元', '150 元'))
            await click('保存草稿')
          }
          await see(page, 'V' + revision)
          await click('提交审批')
          await click('确认提交')
          await button(page, '查看审批进度').waitFor()

          const reviewer = await login(browser, base, 'approver-b', cfg.DEMO_PASSWORD)
          await see(reviewer.getByRole('table', { name: '审批任务' }), '运营甲')
          await button(reviewer, '去审批').click()
          const snapshot = reviewer.locator('.snapshot')
          await see(snapshot, '送审快照 · 修订 ' + revision)
          if (revision === 3) await snapshot.getByText(/150 元/).waitFor()
          await see(snapshot, expected)
          assert.equal(await button(snapshot, '通过审批').isEnabled(), true)
          assert.equal(await button(page, '查看审批进度').isVisible(), true)
        } finally {
          await browser.close()
        }
      },
      resolve('apps/web/dist'),
    )
  })
}
