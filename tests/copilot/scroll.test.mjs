import assert from 'node:assert/strict'
import test from 'node:test'
import { lab, send } from './fixture.mjs'

test('长回答跟随底部，上翻后保留阅读位置，点击、手动回底和新提问恢复跟随', async (t) => {
  const { draft, gateway, browser } = await lab(t)
  const saved = await draft()
  const frames = Array.from({ length: 5 }, () => Promise.withResolvers())
  let round = 0
  await gateway(async (_, frame) => {
    if (++round === 1) {
      for (const next of frames) {
        const content = await next.promise
        if (!content) break
        frame({ choices: [{ delta: { content } }] })
      }
    }
    frame({ choices: [{ delta: { content: '这一轮结束。' }, finish_reason: 'stop' }] })
  })
  const page = await browser(saved.id)
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const log = page.getByRole('log')
  const resume = page.getByRole('button', { name: '回到底部', exact: true })
  const position = () => log.evaluate((el) => el.scrollTop)
  async function atBottom() {
    await page.waitForFunction(() => {
      const el = document.querySelector('[role="log"]')
      return el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop <= 2
    })
    await resume.waitFor({ state: 'hidden' })
  }
  async function append(i, title) {
    frames[i].resolve(
      '## ' + title + '\n\n' + '查询用户并判断是否满足召回条件。\n\n'.repeat(18),
    )
    await log.getByText(title).waitFor()
  }
  async function readEarlier() {
    await log.hover()
    await page.mouse.wheel(0, -360)
    await page.waitForFunction(() => {
      const el = document.querySelector('[role="log"]')
      return el.scrollHeight - el.clientHeight - el.scrollTop > 300
    })
    return position()
  }

  try {
    await send(page, '解释当前流程')
    await append(0, '触发方式')
    await atBottom()
    const earlier = await readEarlier()
    await append(1, '会员信息')
    assert.ok(Math.abs((await position()) - earlier) <= 2, '收到新内容不打断回看')
    const movement = await log.evaluateHandle((el) => {
      const sample = { intermediate: false }
      el.addEventListener(
        'scroll',
        () => (sample.intermediate = el.scrollTop < el.scrollHeight - el.clientHeight - 2),
        { once: true },
      )
      return sample
    })
    await resume.click()
    await atBottom()
    assert.ok(await movement.evaluate((sample) => sample.intermediate), '点击后平滑返回')
    await append(2, '订单记录')
    await atBottom()
    await readEarlier()
    await resume.waitFor()
    await page.mouse.wheel(0, 3000)
    await atBottom()
    await append(3, '发送短信')
    await atBottom()
    await readEarlier()
    await resume.waitFor()
    const title = log.getByText('发送短信')
    const reading = await title.boundingBox()
    frames[4].resolve()
    await log.getByText('已完成', { exact: true }).waitFor()
    assert.ok(Math.abs((await title.boundingBox()).y - reading.y) <= 2, '完成后保持阅读位置')
    await resume.waitFor()
    await send(page, '再说明一次')
    await log.locator('article').nth(1).getByText('已完成', { exact: true }).waitFor()
    await atBottom()
  } finally {
    for (const next of frames) next.resolve()
  }
})
