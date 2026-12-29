import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { withHttp } from '../http-fixture.mjs'
import { candidate, controlledOnline } from '../preflight-fixture.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const see = (page, text) => page.getByText(text, { exact: true }).waitFor()

// Browser.newPage gives each role its own cookies and authenticated session.
async function login(browser, base, account, password) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.setDefaultTimeout(8000)
  await page.goto(new URL(base).origin)
  await page.locator('#email').fill(account + '@flowpilot.test')
  await page.locator('#password').fill(password)
  await button(page, '登录').click()
  return page
}

async function confirmAndRerun(page, count, replay) {
  for (let i = 0; i < count; i++) {
    await button(page, '去确认').first().click()
    const dialog = page.getByRole('dialog', { name: '确认潜在风险' })
    await button(dialog, '符合预期').click()
    await dialog.waitFor({ state: 'hidden' })
  }
  await see(page, '通过 · 业务核对')
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith('/rehearsals/runs') && r.request().method() === 'POST',
    ),
    button(page, replay ? '用当前画布复测' : '全部重新预演').click(),
  ])
  assert.equal(response.status(), 201)
  const run = await response.json()
  assert.equal(run.summary.passed, 1)
  assert.equal(run.summary.questions, 0)
  assert.equal(run.results[0].criteria.length, count)
  await see(page, '通过 · 业务核对')
}

for (const { name, change, expected } of [
  {
    name: '仅修改说明，保留一项风险和两个待确认问题',
    change: 'brief',
    expected:
      '会员满额礼 · 整组 1 个场景 · 通过 0 · 失败 0 · 潜在风险 1 · 未验证 0 · 待确认问题 2',
  },
  {
    name: '修改执行条件后没有匹配报告',
    change: 'condition',
    expected: '送审时暂无匹配报告',
  },
  {
    name: '确认预期后复测通过',
    change: 'confirm',
    expected:
      '会员满额礼 · 整组 1 个场景 · 通过 1 · 失败 0 · 潜在风险 0 · 未验证 0 · 待确认问题 0',
  },
]) {
  test('运营送审、审批人核对冻结摘要 · ' + name, async (t) => {
    const pending = change === 'brief'
    const revision = pending ? 3 : change === 'confirm' ? 1 : 2
    const prompts = controlledOnline(t, (context) => {
      const scene = candidate(context)
      scene.sample.name = '运营专用测试订单'
      if (pending) {
        scene.sample.expected.push({
          ...scene.sample.expected[0],
          eventId: 'E2',
          orderId: 'O2',
        })
        scene.sample.events.push({
          ...scene.sample.events[0],
          eventId: 'E2',
          orderId: 'O2',
          occurredAt: '2026-12-17T08:00:00+08:00',
        })
      }
      return { scenes: [scene] }
    })
    await withHttp(
      t,
      async ({ base, cfg, db }) => {
        const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
        try {
          const page = await login(browser, base, 'operator-a', cfg.DEMO_PASSWORD)
          const click = (name) => button(page, name).click()
          await page.locator('.examples button').filter({ hasText: '会员满额礼' }).click()
          await page.getByLabel('活动规则', { exact: true }).fill('')
          await click('保存并编排')
          if (pending) {
            await page.getByLabel('比较方式').last().selectOption('gt')
            await click('保存')
            await see(page, '修订 2 · 已保存')
          }
          await click('活动预演')
          const editorUrl = page.url()
          await click('生成用例')
          await click('执行用例（1）')
          await see(page, '潜在风险 · 待确认')
          await click('详情')
          assert.equal(await button(page, '去确认').count(), pending ? 2 : 1)
          if (change === 'confirm') {
            await confirmAndRerun(page, 1, false)
          } else if (change === 'condition') {
            await page.getByLabel('比较方式').last().selectOption('gt')
            await see(page, '画布已修改，等待复测')
            await click('保存')
            await see(page, '修订 2 · 已保存')
          }
          await click('返回工作台')
          if (pending) {
            await click('编辑')
            await page
              .getByLabel('活动规则', { exact: true })
              .fill('只补充运营说明，执行流程不变')
            await click('保存草稿')
          }
          await see(page, 'V' + revision)
          const [latest] = await db.query(
            'SELECT id,created_at FROM rehearsal_runs ORDER BY created_at DESC LIMIT 1',
          )
          await click('提交审批')
          assert.ok(await button(page, '确认提交').isEnabled())
          await click('确认提交')
          await button(page, '查看审批进度').waitFor()
          await click('查看详情')
          const checkSnapshot = async (viewer) => {
            const snapshot = viewer.locator('.snapshot')
            await see(snapshot, '送审快照 · 修订 ' + revision)
            if (change === 'condition') {
              await see(snapshot, expected)
              assert.ok(await button(snapshot, '查看预演报告').isDisabled())
            } else {
              await button(snapshot, '查看预演报告').click()
              const report = viewer.getByRole('dialog', { name: '送审材料' })
              for (const label of expected.split(' · '))
                await see(report.locator('.approvalReportSummary'), label)
              const events = report.getByLabel('场景明细')
              await events.waitFor()
              assert.equal(await events.locator('h4').count(), pending ? 2 : 1)
              assert.equal(
                await events.getByText('待确认', { exact: true }).count(),
                pending ? 2 : 0,
              )
              // Generated samples supply the public scene title. Keep identifiers and the private question out.
              await events.getByRole('heading', { name: '运营专用测试订单' }).waitFor()
              assert.doesNotMatch(
                await report.innerText(),
                /本次购买是否应当发券|\b(?:O1|E1|O2|E2)\b/,
              )
              assert.equal(
                await report.getByRole('button', { name: /去确认|重新预演|复测|应用/ }).count(),
                0,
              )
              const when = latest.created_at.toLocaleString('zh-CN', {
                timeZone: 'Asia/Shanghai',
                dateStyle: 'short',
                timeStyle: 'medium',
                hour12: false,
              })
              const detail = await report.locator('.approvalReportSummary').innerText()
              assert.ok(detail.includes(when), detail)
              assert.match(detail, /仅执行检查 0.*核对偏差 0.*执行异常 0/)
              await button(report, '关闭').click()
            }
            if (pending) await see(snapshot, '只补充运营说明，执行流程不变')
            assert.doesNotMatch(
              await snapshot.innerText(),
              /运营专用测试订单|本次购买是否应当发券/,
            )
            assert.equal(await button(snapshot, '去确认').count(), 0)
          }
          await checkSnapshot(page)
          const reviewer = await login(browser, base, 'approver-b', cfg.DEMO_PASSWORD)
          await see(reviewer.getByRole('table', { name: '审批任务' }), '运营甲')
          await button(reviewer, '去审批').click()
          await checkSnapshot(reviewer)
          if (pending) {
            // Resolve both questions after submission. Even a fresh read must show the original counts.
            await page.goto(editorUrl)
            await click('活动预演')
            await click('预演记录')
            await click('回放')
            await click('详情')
            await confirmAndRerun(page, 2, true)
            await reviewer.reload()
            await checkSnapshot(reviewer)
          }
          assert.ok(await button(reviewer.locator('.snapshot'), '通过审批').isEnabled())
          assert.equal(
            (await reviewer.request.get(base + '/rehearsals/runs/' + latest.id)).status(),
            403,
          )
          assert.equal(prompts.length, 3)
          assert.deepEqual(await db.query('SELECT * FROM demo_actions'), [])
        } finally {
          await browser.close()
        }
      },
      resolve('apps/web/dist'),
    )
  })
}
