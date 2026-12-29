import assert from 'node:assert/strict'
import test from 'node:test'
import { requestModel } from '../../packages/database/dist/model.js'

const done = 'data: [DONE]\n\n'
const frame = (delta, finish_reason = null) =>
  'data: ' +
  JSON.stringify({
    id: 'stream-fixture',
    model: 'deepseek-flash',
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta, finish_reason }],
  }) +
  '\n\n'

async function receive(t, body, options = {}) {
  const stub = t.mock.method(globalThis, 'fetch', async () => new Response(body))
  let call, result, error
  let text = ''
  try {
    result = await requestModel(
      { port: 1, model: 'fixture' },
      {
        promptVersion: 'copilot-v4',
        attempt: 1,
        messages: [],
        onText: (part) => (text += part),
        log: async (record) => {
          call = record
        },
        ...options,
      },
    )
  } catch (cause) {
    error = cause
  } finally {
    stub.mock.restore()
  }
  return { result, call, error, text }
}

test('逐字小帧超过旧上限，跨 UTF-8 分块和缺少用量仍完整接收', async (t) => {
  const data = frame({ content: '券' }).repeat(2000) + frame({}, 'stop') + done
  assert.ok(data.length > 262144)
  const bytes = new TextEncoder().encode(data)
  const split = bytes.indexOf(0xe5) + 1
  const body = new ReadableStream({
    start(c) {
      c.enqueue(bytes.slice(0, split))
      c.enqueue(bytes.slice(split))
      c.close()
    },
  })
  const { result, text, call, error } = await receive(t, body)
  assert.ifError(error)
  assert.equal(result.content, '券'.repeat(2000))
  assert.equal(text, result.content)
  assert.equal(call.outputTokens, undefined)
  assert.deepEqual(call.diagnostics, {
    httpStatus: 200,
    contentChars: 2000,
    streamChars: data.length,
    finishReason: 'stop',
    done: true,
  })
})

for (const [promptVersion, limit] of [
  ['copilot-v4', 4194304],
  ['copilot-v5', 4194304],
  ['preflight-v1', 4194304],
  ['flow-audit-v1', 1048576],
  ['citation-v1', 262144],
]) {
  test(promptVersion + ' 的协议上限允许恰好到达，超出一个字符即拒绝', async (t) => {
    const answer = frame({ content: '完成' }, 'stop') + done
    const data = ':'.padEnd(limit - answer.length - 2) + '\n\n' + answer
    const ok = await receive(t, data, { promptVersion })
    assert.ifError(ok.error)
    assert.equal(ok.result.content, '完成')
    const failed = await receive(t, ':' + data, { promptVersion })
    assert.ok(failed.error)
    assert.equal(failed.call.diagnostics.errorCode, 'stream_limit')
    assert.equal(failed.call.diagnostics.streamChars, limit + 1)
  })
}

test('正文与工具参数共享独立预算，超过时不下发越界正文', async (t) => {
  const tool = { name: 'propose', description: '', parameters: {} }
  const content = '甲'.repeat(262142)
  const part = { index: 0, function: { name: 'propose', arguments: '{}' } }
  const last = frame({ tool_calls: [part] }, 'tool_calls') + done
  const ok = await receive(t, frame({ content }) + last, { tools: [tool] })
  assert.ifError(ok.error)
  assert.deepEqual(ok.result.toolCall, { name: 'propose', arguments: {} })
  assert.equal(ok.call.diagnostics.contentChars, content.length)
  const over = await receive(t, frame({ content: content + '乙' }) + last, { tools: [tool] })
  assert.equal(over.call.diagnostics.errorCode, 'content_limit')
  const extra = await receive(
    t,
    frame({ content }) + frame({ content: '越界了' }, 'stop') + done,
  )
  assert.equal(extra.call.diagnostics.errorCode, 'content_limit')
  assert.equal(extra.text.length, content.length)
})

test('区分断流、截断、无效帧和服务异常，保护用量和诊断字段', async (t) => {
  const start = frame({ content: '部分' })
  const usage = 'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":2}}\n\n'
  for (const [suffix, code] of [
    [frame({}, 'stop'), 'interrupted'],
    [frame({}, 'length') + done, 'output_limit'],
    [frame({}, 'sensitive-value') + done, 'invalid_response'],
    ['data: {"error":{"message":"sensitive-value"}}\n\n', 'provider_error'],
    ['data: not-json\n\n', 'invalid_response'],
    [done, 'invalid_response'],
    [
      frame(
        { tool_calls: [{ index: 0, function: { name: 'propose', arguments: '{' } }] },
        'tool_calls',
      ) + done,
      'invalid_response',
    ],
  ]) {
    const { error, call } = await receive(t, start + usage + suffix, {
      tools: [{ name: 'propose', description: '', parameters: {} }],
    })
    assert.ok(error)
    assert.equal(call.status, 'failed')
    assert.equal(call.diagnostics.errorCode, code)
    assert.equal(call.outputTokens, 2)
    assert.doesNotMatch(JSON.stringify(call) + error.message, /sensitive-value/)
  }
})

test('上游错误帧的用量保留，畸形选项不能与后续合法工具拼成提案', async (t) => {
  const failure = await receive(
    t,
    'data: {"usage":{"completion_tokens":4},"error":{"message":"SECRET"}}\n\n',
  )
  assert.equal(failure.call.outputTokens, 4)
  assert.equal(failure.call.diagnostics.errorCode, 'provider_error')
  const part = { index: 0, function: { name: 'propose', arguments: '{}' } }
  const tool = { name: 'propose', description: '', parameters: {} }
  const invalid = await receive(
    t,
    'data: {"choices":[null]}\n\n' + frame({ tool_calls: [part] }, 'tool_calls') + done,
    { tools: [tool] },
  )
  assert.equal(invalid.result, undefined)
  assert.equal(invalid.call.diagnostics.errorCode, 'invalid_response')
})

test('兼容独立的用量事件，非流式错误页面归为响应格式异常', async (t) => {
  const usage = 'data: {"usage":{"prompt_tokens":12,"completion_tokens":2}}\n\n'
  const { error, call } = await receive(t, frame({ content: '完整' }, 'stop') + usage + done)
  assert.ifError(error)
  assert.equal(call.outputTokens, 2)
  assert.equal(call.inputTokens, 12)
  const invalid = await receive(t, '<html>unexpected</html>')
  assert.equal(invalid.call.diagnostics.errorCode, 'invalid_response')
  for (const body of [': keep-alive\n\n', 'data: {']) {
    const early = await receive(t, body)
    assert.equal(early.call.diagnostics.errorCode, 'interrupted')
  }
})

test('不能跨候选或跳过损坏的工具片段拼接提案', async (t) => {
  const tool = { name: 'propose', description: '', parameters: {} }
  const start = frame({
    tool_calls: [{ index: 0, function: { name: 'propose', arguments: '{"amount":1' } }],
  })
  const last = frame(
    { tool_calls: [{ index: 0, function: { arguments: '000}' } }] },
    'tool_calls',
  )
  for (const choice of [
    { index: 1, delta: { tool_calls: [{ index: 0, function: { arguments: '5' } }] } },
    { delta: '5' },
    { delta: { tool_calls: [{ index: 0, function: '5' }] } },
  ]) {
    const invalid = 'data: ' + JSON.stringify({ choices: [choice] }) + '\n\n'
    const { call, result } = await receive(t, start + invalid + last + done, { tools: [tool] })
    assert.equal(call.diagnostics.errorCode, 'invalid_response')
    assert.equal(result, undefined)
  }
})

test('拒绝工具参数中损坏的 UTF-8，避免替换字符混入提案', async (t) => {
  const part = { index: 0, function: { name: 'propose', arguments: '{"value":"~"}' } }
  const bytes = new TextEncoder().encode(frame({ tool_calls: [part] }, 'tool_calls') + done)
  bytes[bytes.indexOf(126)] = 255
  const failed = await receive(t, bytes, {
    tools: [{ name: 'propose', description: '', parameters: {} }],
  })
  assert.equal(failed.call.status, 'failed')
  assert.equal(failed.call.diagnostics.errorCode, 'invalid_response')
})

test('主动取消和本机超时分别记录，即便尚未收到首帧', async (t) => {
  for (const status of ['timeout', 'cancelled']) {
    const controller = new AbortController()
    const aborted = AbortSignal.abort()
    const timer = t.mock.method(AbortSignal, 'timeout', () =>
      status === 'timeout' ? aborted : controller.signal,
    )
    const { call, error } = await receive(t, frame({ content: '迟到' }, 'stop') + done, {
      signal: status === 'cancelled' ? aborted : undefined,
    })
    timer.mock.restore()
    assert.ok(error)
    assert.equal(call.status, status)
    assert.equal(call.diagnostics.errorCode, status)
    assert.equal(call.diagnostics.done, false)
    assert.equal(call.diagnostics.contentChars, 0)
  }
})

test('对话允许模型分片选择检索，拒绝未声明的工具和同一轮多个调用', async (t) => {
  const tools = ['propose', 'search_knowledge'].map((name) => ({
    name,
    description: '',
    parameters: {},
  }))
  const start = frame({
    tool_calls: [{ index: 0, function: { name: 'search_', arguments: '{' } }],
  })
  const end = frame(
    { tool_calls: [{ index: 0, function: { name: 'knowledge', arguments: '}' } }] },
    'tool_calls',
  )
  const success = await receive(t, start + end + done, { tools })
  assert.deepEqual(success.result?.toolCall, { name: 'search_knowledge', arguments: {} })
  const extra = { index: 1, function: { name: 'propose', arguments: '{}' } }
  for (const data of [
    frame(
      { tool_calls: [{ index: 0, function: { name: 'publish', arguments: '{}' } }] },
      'tool_calls',
    ),
    start + frame({ tool_calls: [extra] }) + end,
  ]) {
    let unexpected = 0
    const { call, result } = await receive(t, data + done, {
      tools,
      onUnexpectedTool: () => unexpected++,
    })
    assert.equal(unexpected, 1)
    assert.equal(call.diagnostics.errorCode, 'invalid_response')
    assert.equal(result, undefined)
  }
})

test('本轮越权工具仅通知一次，保留错误码且不转发工具名或参数', async (t) => {
  const start = frame({ tool_calls: [{ index: 0, function: { name: 'pro' } }] })
  const end = frame(
    { tool_calls: [{ index: 0, function: { name: 'pose', arguments: '{"secret":"VALUE"}' } }] },
    'tool_calls',
  )
  for (const tools of [
    undefined,
    [],
    [{ name: 'search_knowledge', description: '', parameters: {} }],
  ]) {
    const events = []
    const { result, error, call } = await receive(t, start + end + done, {
      tools,
      onUnexpectedTool: (...args) => events.push(args),
      onToolName: (name) => events.push([name]),
    })
    assert.equal(result, undefined)
    assert.equal(call.diagnostics.errorCode, 'invalid_response')
    assert.deepEqual(events, [[]])
    assert.doesNotMatch(JSON.stringify(call) + error.message, /VALUE/)
  }
})

test('合法分片、普通断流和工具参数异常不触发越权提示', async (t) => {
  const events = []
  const options = {
    tools: [{ name: 'propose', description: '', parameters: {} }],
    onUnexpectedTool: () => events.push('denied'),
    onToolName: (name) => events.push(name),
  }
  const start = frame({ tool_calls: [{ index: 0, function: { name: 'pro' } }] })
  const end = (args) =>
    frame(
      { tool_calls: [{ index: 0, function: { name: 'pose', arguments: args } }] },
      'tool_calls',
    )
  const partial = await receive(t, start, options)
  assert.equal(partial.call.diagnostics.errorCode, 'interrupted')
  const invalid = await receive(t, start + end('{') + done, options)
  assert.equal(invalid.call.diagnostics.errorCode, 'invalid_response')
  const valid = await receive(t, start + end('{}') + done, options)
  assert.deepEqual(valid.result.toolCall, { name: 'propose', arguments: {} })
  assert.deepEqual(events, ['propose', 'propose'])
})
