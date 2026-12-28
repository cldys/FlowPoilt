import assert from 'node:assert/strict'
import test from 'node:test'
import { lab } from './fixture.mjs'

test('PC 助手可调宽、记忆和复位，属性与仿真保留独立空间', async (t) => {
  const { draft, browser } = await lab(t)
  const page = await browser((await draft()).id)
  const panel = page.getByRole('complementary', { name: 'AI 编排助手', exact: true })
  const separator = panel.getByRole('separator', { name: '调整助手宽度' })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const width = async () => (await panel.boundingBox()).width
  const viewport = (width) => page.setViewportSize({ width, height: 800 })
  for (const [size, expected] of [
    [1440, 440],
    [1920, 520],
    [2560, 560],
    [1366, 400],
  ]) {
    await viewport(size)
    await page.waitForFunction(
      (w) => document.querySelector('.copilot').offsetWidth === w,
      expected,
    )
    assert.ok((await page.locator('.board').boundingBox()).width > 650)
  }
  const grip = await separator.boundingBox()
  const x = grip.x + grip.width / 2
  const y = grip.y + grip.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 120, y, { steps: 5 })
  await page.mouse.up()
  assert.equal(await width(), 520)
  await button('关闭助手').click()
  assert.ok((await page.locator('.inspector:not(.copilot)').boundingBox()).width < 365)
  await page.reload()
  await button('编排助手').click()
  assert.equal(await width(), 520)
  await separator.press('ArrowLeft')
  assert.ok((await width()) > 520)
  await separator.press('ArrowRight')
  assert.equal(await width(), 520)
  await separator.press('Home')
  assert.equal(await width(), 360)
  await separator.press('End')
  assert.equal(await width(), 680)
  await viewport(1024)
  await page.waitForFunction(() => document.querySelector('.board').offsetWidth >= 400)
  // Focusing the divider on a narrow screen must not replace the saved width with its cap.
  await separator.click()
  await viewport(1366)
  await page.waitForFunction(() => document.querySelector('.copilot').offsetWidth === 680)
  await separator.press('Enter')
  assert.equal(await width(), 400)
  await viewport(1280)
  await button('活动预演').click()
  await page.locator('.labTop').waitFor()
  await button('展开助手').click()
  assert.ok((await width()) >= 570)
  assert.equal(await page.locator('.palette').isVisible(), false)
  for (const region of [page.locator('.lab'), panel])
    assert.ok(await region.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button('还原助手').click()
  assert.ok(await page.locator('.palette').isVisible())
  assert.equal(await width(), 400)
  await separator.press('ArrowLeft')
  await separator.dblclick()
  assert.equal(await width(), 400)
  await page.reload()
  await button('编排助手').click()
  assert.equal(await width(), 400)
})
