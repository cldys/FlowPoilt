import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, send } from './fixture.mjs'
test('X02 · 停止后立即重发，只有第二条模型回复完成', async (t) => {
  const { browser, draft, db, api, gateway } = await lab(t)
  const saved = await draft()
  let calls = 0
  await gateway((_, frame, res) => {
    if (++calls === 1) {
      frame({ choices: [{ delta: { content: '正在检查' } }] })
      return new Promise((resolve) => res.once('close', resolve))
    }
    frame({ choices: [{ delta: { content: '仍需用独立用例验证。' }, finish_reason: 'stop' }] })
  })
  const page = await browser(saved.id)
  await send(page, '检查画布')
  await page.getByText('正在检查').waitFor()
  await page.getByRole('button', { name: '停止' }).click()
  await send(page, '检查当前画布的流程结构')
  await page.getByText('已完成', { exact: true }).waitFor()
  await page.getByText('已停止，未修改画布。').waitFor()
  assert.equal(await page.getByRole('log').locator('[aria-current="step"]').count(), 0)
  assert.equal(calls, 2)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
  const rows = await db.query('SELECT status,answer FROM ai_messages ORDER BY created_at')
  assert.deepEqual(rows, [
    { status: 'cancelled', answer: null },
    { status: 'completed', answer: '仍需用独立用例验证。' },
  ])
})
test('X02 · 工具参数只收到一半时断开，取消调用且不混入下一条消息', async (t) => {
  const { draft, api, http, gateway, ask, db } = await lab(t)
  const saved = await draft()
  const session = await api('ai/sessions', { workflowId: saved.id })
  const input = {
    source: 'model',
    revision: 1,
    document: saved.document,
    instruction: '只把金额门槛调到 150 元',
  }
  const requests = []
  await gateway(async (body, frame, res) => {
    requests.push(body)
    if (requests.length === 1) {
      frame({
        choices: [
          {
            delta: {
              content: '即将生成',
              tool_calls: [{ index: 0, function: { name: 'propose', arguments: '{"edit":' } }],
            },
          },
        ],
      })
      await new Promise((resolve) => res.once('close', resolve))
    } else frame({ choices: [{ delta: { content: '第二条完整答复' }, finish_reason: 'stop' }] })
  })
  const res = await http('ai/sessions/' + session.id + '/messages', input)
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let received = ''
  while (!received.includes('即将生成')) {
    const { value, done } = await reader.read()
    assert.equal(done, false)
    received += value
  }
  await reader.cancel()
  const next = await ask(session, { ...input, instruction: '检查画布' })
  assert.equal(next.at(-1).type, 'done')
  assert.equal(
    next
      .filter((e) => e.type === 'text')
      .map((e) => e.text)
      .join(''),
    '第二条完整答复',
  )
  assert.ok(!JSON.stringify(requests[1]).includes('即将生成'))
  for (let i = 0; i < 30; i++) {
    const [first] = await db.query(
      'SELECT status,answer,proposal FROM ai_messages WHERE instruction=$1',
      [input.instruction],
    )
    if (first.status === 'cancelled') {
      assert.equal(first.proposal, null)
      assert.equal(first.answer, null)
      assert.equal((await api('ai/calls')).filter((x) => x.status === 'cancelled').length, 1)
      assert.deepEqual(await api('workflows/' + saved.id), saved)
      return
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.fail('断开后仍存在未取消的调用')
})
test('X03 · 本地协议替身核对调用标识、累计用量、缺失用量和截断响应', async (t) => {
  const { draft, api, http, gateway, ask, db } = await lab(t)
  const saved = await draft()
  const session = await api('ai/sessions', { workflowId: saved.id })
  const input = {
    source: 'model',
    revision: 1,
    document: saved.document,
    instruction: '检查流程',
  }
  const ids = []
  await gateway((body, frame, res, id) => {
    ids.push(id)
    frame({ id: 'chat-1', choices: [{ delta: { content: '检查' } }] })
    if (ids.length === 3) return res.end()
    frame({ choices: [{ delta: { content: '完毕' }, finish_reason: 'stop' }] })
    if (ids.length === 1)
      frame({ choices: [], usage: { prompt_tokens: 21, completion_tokens: 5 } })
  })
  const events = await ask(session, input)
  assert.equal(
    events
      .filter((e) => e.type === 'text')
      .map((e) => e.text)
      .join(''),
    '检查完毕',
  )
  const { call } = events.at(-1)
  assert.deepEqual(
    [call.id, call.providerId, call.inputTokens, call.outputTokens],
    [ids[0], 'chat-1', 21, 5],
  )
  assert.equal((await ask(session, input)).at(-1).call.inputTokens, undefined)
  assert.equal((await ask(session, input)).at(-1).type, 'error')
  const calls = await api('ai/calls')
  assert.equal(calls.length, 3)
  assert.equal(calls[0].status, 'failed')
  assert.equal(calls[1].outputTokens, null)
  assert.deepEqual(await api('ai/calls', undefined, 'other'), [])
  assert.equal(
    (await http('ai/sessions/' + session.id + '/messages', input, 'other')).status,
    404,
  )
  assert.equal(
    (await db.query("SELECT answer FROM ai_messages WHERE status='failed'"))[0].answer,
    null,
  )
})
