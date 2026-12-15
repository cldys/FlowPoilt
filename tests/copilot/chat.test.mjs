import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, send } from './fixture.mjs'
test('X02 · 停止后立即重发，预置演示没有模型用量', async (t) => {
  const { browser, draft, db, api } = await lab(t)
  const saved = await draft()
  const page = await browser(saved.id)
  await page.getByText(/模型不可用/).waitFor()
  await send(page, '检查画布')
  await page.getByRole('button', { name: '停止' }).click()
  await send(page, '检查当前画布的流程结构')
  await page.getByText(/仍需用独立用例/).waitFor()
  await page.getByText('已停止，未修改画布。').waitFor()
  assert.deepEqual(await api('ai/calls'), [])
  assert.deepEqual(await api('workflows/' + saved.id), saved)
  const rows = await db.query('SELECT status,answer FROM ai_messages ORDER BY created_at')
  assert.equal(rows.at(-1).status, 'completed')
  for (const row of rows.slice(0, -1))
    assert.deepEqual(row, { status: 'cancelled', answer: null })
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
