import assert from 'node:assert/strict'
import test from 'node:test'
import { lab, modelReplies, send } from './fixture.mjs'

test('回答完成后保留列表里的大于号和数值区间，引用和代码仍按原意显示', async (t) => {
  const { draft, gateway, browser } = await lab(t)
  await modelReplies(
    gateway,
    [
      '- > 100 元且 < 200 元',
      '- 未登录 10~20 天或 30~60 天',
      '',
      '> 仅供参考',
      '',
      '```text',
      '- > 100',
      '```',
    ].join('\n'),
  )
  const page = await browser((await draft()).id)
  await send(page, '解释金额和天数条件')
  const turn = page.getByRole('log').locator('article')
  await turn.getByText('已完成', { exact: true }).waitFor()
  assert.deepEqual(await turn.locator('ul li').allInnerTexts(), [
    '> 100 元且 < 200 元',
    '未登录 10~20 天或 30~60 天',
  ])
  assert.equal(await turn.locator('blockquote').innerText(), '仅供参考')
  assert.equal((await turn.locator('pre').innerText()).trimEnd(), '- > 100')
})

test('PC 助手在接收时排版跨帧标记，宽表格与代码不撑开面板，复制保留原文', async (t) => {
  const { draft, gateway, browser } = await lab(t)
  const saved = await draft()
  const code = 'const rule = "' + '30天'.repeat(50) + '"'
  const start = '## 触发方式\n\n流程由**手动触发'
  const middle = '**（节点 `manual'
  const header = [
    '`）启动。',
    '',
    '1. 条件判断',
    '   - 未登录超过 30 天',
    '',
    '> 仅供预览',
    '',
    '| 条件 | 说明 | 分支 | 结果 | 后续处理 |',
    '| --- | -',
  ].join('\n')
  const body = [
    '-- | --- | --- | --- |',
    '| 是 | 持续未登录 | 未登录 | 召回 | 发送短信 |',
    '',
    '```js',
    code,
    '``',
  ].join('\n')
  const end = '`\n\n<img src="/unexpected"> ![图片](/unexpected) [查看](javascript:alert)'
  const stages = [start, middle, header, body].map((content) => ({
    content,
    ...Promise.withResolvers(),
  }))
  await gateway(async (_, frame) => {
    for (const stage of stages) {
      frame({ choices: [{ delta: { content: stage.content } }] })
      await stage.promise
    }
    frame({ choices: [{ delta: { content: end }, finish_reason: 'stop' }] })
  })
  const page = await browser(saved.id)
  await page.setViewportSize({ width: 1280, height: 720 })
  // Keep the desktop clipboard untouched and simulate denied permission on retry.
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (value) => {
      window.copied = value
    }
  })
  const requests = []
  page.on('request', (request) => {
    if (request.url().endsWith('/unexpected')) requests.push(request.url())
  })
  const log = page.getByRole('log')
  const turn = log.locator('article')
  const copy = turn.getByRole('button', { name: '复制回答' })
  try {
    await send(page, '请解释当前流程')
    await turn.getByText(/手动触发/).waitFor()
    assert.equal(await turn.getByRole('heading', { name: '触发方式' }).count(), 1)
    assert.equal(
      await turn.getByText('手动触发', { exact: true }).evaluate((el) => el.tagName),
      'STRONG',
    )
    assert.doesNotMatch(await turn.innerText(), /\*\*|##/)
    assert.equal(await copy.count(), 0)
    assert.ok(await turn.locator('.aiCursor').isVisible())
    stages[0].resolve()
    await turn.getByText('manual', { exact: true }).waitFor()
    assert.equal(await turn.locator('code').innerText(), 'manual')
    stages[1].resolve()
    await turn.getByText(/仅供预览/).waitFor()
    assert.equal(await turn.getByRole('columnheader').count(), 5, '分隔线尚未收齐时显示表头')
    stages[2].resolve()
    await turn.locator('pre').waitFor()
    assert.equal(await turn.locator('ol ul li').innerText(), '未登录超过 30 天')
    assert.equal(await turn.locator('blockquote').innerText(), '仅供预览')
    assert.equal(await turn.getByRole('table').count(), 1)
    assert.equal(
      (await turn.locator('pre code').innerText()).trimEnd(),
      code,
      '隐藏半截代码围栏',
    )
    await turn.getByRole('button', { name: '复制代码' }).click()
    await turn.getByText('已复制').waitFor()
    assert.equal(await page.evaluate(() => window.copied), code)
    for (const item of [turn.locator('table'), turn.locator('code').last()]) {
      assert.ok(
        await item.evaluate(
          (el) => el.parentElement.scrollWidth > el.parentElement.clientWidth,
        ),
      )
    }
    assert.ok(await log.evaluate((el) => el.scrollWidth <= el.clientWidth))
  } finally {
    for (const stage of stages) stage.resolve()
  }
  await copy.waitFor()
  assert.equal(await turn.locator('.aiCursor, img, a[href^="javascript:"]').count(), 0)
  assert.deepEqual(requests, [])
  await copy.click()
  assert.equal(await page.evaluate(() => window.copied), start + middle + header + body + end)
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new DOMException('denied')
    }
  })
  await copy.click()
  await turn.getByText(/复制失败/).waitFor()
})
