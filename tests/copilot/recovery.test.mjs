import assert from 'node:assert/strict'
import test from 'node:test'
import { lab, send } from './fixture.mjs'

const button = (area, name) => area.getByRole('button', { name, exact: true })

test('解释当前流程时保留未完成正文和明细，重试收齐长回复且草稿不变', async (t) => {
  const { draft, gateway, browser, api } = await lab(t)
  const saved = await draft()
  const partial = '先检查会员资格。'.repeat(40)
  let count = 0
  await gateway((_, frame, res) => {
    if (++count === 1) {
      frame({
        id: 'first-try',
        choices: [
          {
            delta: {
              content: partial,
              tool_calls: [{ index: 0, function: { name: 'propose', arguments: '{"edit":' } }],
            },
          },
        ],
      })
      return res.end()
    }
    for (let i = 0; i < 2000; i++) {
      frame({
        id: 'second-try',
        object: 'chat.completion.chunk',
        model: 'lab-fixed',
        choices: [{ index: 0, delta: { content: '券' }, finish_reason: null }],
      })
    }
    frame({ choices: [{ delta: { content: '结束。' }, finish_reason: 'stop' }] })
  })
  const page = await browser(saved.id)
  await page.setViewportSize({ width: 1280, height: 720 })
  await button(page, '解释当前流程').click()
  await button(page, '发送').click()
  const log = page.getByRole('log')
  const first = log.locator('article').first()
  await first.locator('.aiWarning').waitFor()
  assert.match(await first.innerText(), /回复未完成/)
  assert.match(await first.innerText(), /模型连接中断/)
  assert.ok((await first.innerText()).includes(partial))
  assert.equal(await button(first, '确认应用').count(), 0)
  const retry = button(first, '重新生成')
  const bounds = await log.boundingBox()
  const action = await retry.boundingBox()
  assert.ok(action.y >= bounds.y && action.y + action.height <= bounds.y + bounds.height)
  await first.getByText(/调用明细/).click()
  const detail = await first.innerText()
  for (const value of [
    'interrupted',
    'HTTP 200',
    '正文 ' + partial.length,
    '未收到',
    '输入 未知',
  ])
    assert.ok(detail.includes(value), value)
  assert.ok(await log.evaluate((node) => node.scrollWidth <= node.clientWidth))
  await retry.press('Enter')
  const second = log.locator('article').nth(1)
  await second.getByText('已完成', { exact: true }).waitFor()
  assert.ok((await second.innerText()).includes('券'.repeat(2000) + '结束。'))
  await second.getByText(/调用明细/).click()
  const calls = await api('ai/calls')
  assert.equal(calls.length, 2)
  assert.ok(calls[0].diagnostics.streamChars > 262144)
  assert.ok((await second.innerText()).includes('流 ' + calls[0].diagnostics.streamChars))
  assert.match(await second.innerText(), /stop/)
  assert.ok(await log.evaluate((node) => node.scrollWidth <= node.clientWidth))
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})

test('浏览器只收到部分事件后连接结束，保留片段，重试可停止并重新发送', async (t) => {
  const { draft, gateway, browser } = await lab(t)
  const saved = await draft()
  let attempts = 0
  await gateway(async (_, frame, res) => {
    if (++attempts === 1) {
      frame({ choices: [{ delta: { content: '等待停止' } }] })
      return new Promise((resolve) => res.once('close', resolve))
    }
    frame({ choices: [{ delta: { content: '新请求正常' }, finish_reason: 'stop' }] })
  })
  const page = await browser(saved.id)
  await page.route(
    '**/ai/sessions/*/messages',
    (route) =>
      route.fulfill({
        contentType: 'text/event-stream',
        body: 'data: {"type":"text","text":"**浏览器已收到的开头"}\n\n',
      }),
    { times: 1 },
  )
  await send(page, '解释当前流程')
  const log = page.getByRole('log')
  await log.locator('.aiWarning').waitFor()
  assert.equal(await log.locator('strong').innerText(), '浏览器已收到的开头')
  assert.equal(await log.locator('.aiCursor').count(), 0)
  assert.match(await log.innerText(), /回复未完成/)
  assert.equal(await log.getByText(/调用明细/).count(), 0)
  await button(log, '重新生成').click()
  await log.getByText('等待停止').waitFor()
  await button(page, '停止').click()
  await send(page, '再试一次')
  await log.getByText('新请求正常').waitFor()
  assert.match(await log.innerText(), /已停止/)
  assert.equal(attempts, 2)
})
