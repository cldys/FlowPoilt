import assert from 'node:assert/strict'
import test from 'node:test'
import { requestModel } from '../../packages/database/dist/model.js'
import {
  generateKnowledge,
  rewriteKnowledge,
} from '../../apps/api/dist/knowledge-generation.js'

const gateway = { provider: 'deepseek', model: 'deepseek-flash' }

function deepSeek(t, ...responses) {
  const previous = process.env.DEEPSEEK_API_KEY
  process.env.DEEPSEEK_API_KEY = 'test'
  t.after(() => {
    if (previous === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = previous
  })
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    requests.push(JSON.parse(init.body))
    const reply = responses.shift()
    if (reply instanceof Response) return reply
    const content = typeof reply === 'string' ? reply : JSON.stringify(reply)
    const frame = {
      id: 'fixture',
      choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 500, completion_tokens: 70 },
    }
    return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n')
  })
  return requests
}

test('知识回答和核验使用独立的输出预算，不改变既有短回复上限', async (t) => {
  const requests = deepSeek(t, {}, {}, {}, {})
  for (const promptVersion of [
    'knowledge-answer-v1',
    'knowledge-verify-v1',
    'knowledge-rewrite-v1',
    'citation-v1',
  ]) {
    await requestModel(gateway, {
      promptVersion,
      attempt: 1,
      messages: [],
      log: async () => {},
    })
  }
  assert.deepEqual(
    requests.map((request) => request.max_tokens),
    [1000, 1000, 1000, 512],
  )
})

const spring = '春季活动会员实付满 100 元赠 20 元券。'
const summer = '夏季活动会员实付满 100 元赠 30 元券。'
const evidence = [spring, summer].map((quote, i) => ({
  id: 'private-doc-id-' + i,
  title: '活动规则.md',
  ordinal: 2,
  passage: quote + '仅限首单。',
  quote,
  rerankScore: 1,
}))
const question = '那实付刚好 100 元能领多少？'
const history = [{ question: '春季活动限首单吗？', answer: '仅限首单。', id: 'private-id' }]
const claim = {
  text: '春季活动会员首单实付 100 元可领 20 元券。',
  sources: [1],
}
const draft = { status: 'answered', claims: [claim] }

function setup(t, ...responses) {
  const requests = deepSeek(t, ...responses)
  const calls = []
  const stages = []
  const input = {
    gateway,
    question,
    history,
    evidence,
    signal: AbortSignal.timeout(5000),
    log: async (call) => {
      calls.push(call)
    },
    before: async (stage) => {
      stages.push([stage, requests.length])
    },
  }
  return { input, requests, calls, stages }
}

test('先查权限再生成与独立复核，只传临时编号、最近三轮问答和完整片段', async (t) => {
  const { input, requests, calls, stages } = setup(t, draft, { supported: true })
  input.history = [{ question: '不外发', answer: '更早的回答' }, ...Array(3).fill(history[0])]
  const { answer, citations } = await generateKnowledge(input)
  assert.deepEqual(answer, { status: 'answered', claims: [{ text: claim.text, refs: [1] }] })
  assert.deepEqual(citations, [{ ...evidence[0], quote: spring + '仅限首单。' }])
  assert.deepEqual(stages, [
    ['generate', 0],
    ['verify', 1],
  ])
  assert.deepEqual(
    calls.map((c) => [c.promptVersion, c.outputTokens]),
    [
      ['knowledge-answer-v1', 70],
      ['knowledge-verify-v1', 70],
    ],
  )
  for (const request of requests) {
    assert.deepEqual(request.response_format, { type: 'json_object' })
    assert.equal(request.tools, undefined)
    assert.doesNotMatch(JSON.stringify(request), /private-|不外发|rerankScore/)
    const payload = JSON.parse(request.messages[1].content)
    assert.equal(payload.question, question)
    assert.deepEqual(
      payload.history,
      Array(3).fill({ question: history[0].question, answer: history[0].answer }),
    )
    assert.deepEqual(payload.evidence[0], {
      source: 1,
      document: 1,
      ordinal: 2,
      title: '活动规则.md',
      passage: spring + '仅限首单。',
    })
    assert.equal(payload.evidence[1].document, 2)
  }
  assert.deepEqual(JSON.parse(requests[1].messages[1].content).draft, draft)
})

test('同名文档按各自来源核对，合并重复结论和原句后按展示顺序重新编号', async (t) => {
  const other = {
    text: '夏季会员首单满百赠 30 元券。',
    sources: [2],
  }
  const comparison = {
    text: '两项活动面额不同。',
    sources: [...claim.sources, ...other.sources],
  }
  const { input } = setup(
    t,
    {
      status: 'answered',
      claims: [other, claim, other, comparison],
    },
    { supported: true },
  )
  input.question = '对比春季和夏季优惠。'
  const { answer, citations } = await generateKnowledge(input)
  assert.deepEqual(answer.claims, [
    { text: other.text, refs: [1] },
    { text: claim.text, refs: [2] },
    { text: comparison.text, refs: [2, 1] },
  ])
  assert.deepEqual(
    citations.map((c) => [c.id, c.quote]),
    [
      ['private-doc-id-1', summer + '仅限首单。'],
      ['private-doc-id-0', spring + '仅限首单。'],
    ],
  )
})

test('按临时编号回取完整原段，跨多个结论复用同一条引用', async (t) => {
  const claims = Array.from({ length: 3 }, (_, i) => ({ text: '条件' + i, sources: [1, 2] }))
  const { input, requests } = setup(t, { status: 'answered', claims }, { supported: true })
  const { answer, citations } = await generateKnowledge(input)
  assert.deepEqual(
    citations.map((c) => c.quote),
    evidence.map((e) => e.passage),
  )
  assert.deepEqual(
    answer.claims.map((c) => c.refs),
    [
      [1, 2],
      [1, 2],
      [1, 2],
    ],
  )
  assert.deepEqual(JSON.parse(requests[1].messages[1].content).draft.claims, claims)
})

test('不允许新增第六个不同的来源', async (t) => {
  const { input } = setup(
    t,
    { status: 'answered', claims: [{ ...claim, sources: [1, 2, 3, 4, 5, 6] }] },
    { supported: true },
  )
  input.evidence = Array(6).fill(evidence[0])
  await assert.rejects(generateKnowledge(input), /核对/)
})

test('同一活动冲突时保留双方引用，不能借核对通过删去一方', async (t) => {
  const other = '春季活动会员首单实付满 100 元赠 10 元券。'
  const conflict = {
    text: '春季会员首单满百赠券面额有冲突，一份写 20 元，另一份写 10 元。',
    sources: [...claim.sources, 2],
  }
  const { input } = setup(t, { status: 'answered', claims: [conflict] }, { supported: true })
  input.evidence = [evidence[0], { ...evidence[1], passage: other, quote: other }]
  const { answer, citations } = await generateKnowledge(input)
  assert.deepEqual(answer.claims, [{ text: conflict.text, refs: [1, 2] }])
  assert.deepEqual(
    citations.map((c) => c.quote),
    [spring + '仅限首单。', other],
  )
})

test('恰好达标被写成未达标时，复核拒绝必须阻止发布', async (t) => {
  const wrong = { ...claim, text: '春季会员首单实付 100 元未达门槛，需超过 100 元。' }
  const { input, requests } = setup(
    t,
    { status: 'answered', claims: [wrong] },
    { supported: false },
  )
  await assert.rejects(generateKnowledge(input), /核对/)
  assert.deepEqual(JSON.parse(requests[1].messages[1].content).draft.claims, [wrong])
})

test('无候选时直接报告缺依据，不调用模型', async (t) => {
  const { input, requests, stages } = setup(t, { status: 'insufficient' })
  input.evidence = []
  assert.deepEqual(await generateKnowledge(input), {
    answer: { status: 'insufficient', claims: [] },
    citations: [],
  })
  assert.deepEqual(stages, [])
  assert.equal(requests.length, 0)
})

for (const status of ['insufficient', 'clarify']) {
  test(status + ' 不可夹带未核对的结论或来源', async (t) => {
    const { input, requests } = setup(t, { status, claims: [claim] })
    const result = await generateKnowledge(input)
    assert.equal(result.answer.status, status)
    assert.deepEqual(result.citations, [])
    assert.equal(requests.length, 1)
    if (status === 'insufficient') assert.deepEqual(result.answer.claims, [])
    else {
      assert.deepEqual(result.answer.claims[0].refs, [])
      assert.doesNotMatch(result.answer.claims[0].text, /100|20|首单/)
    }
  })
}

for (const [name, invalid] of [
  ['截断 JSON', '{"status":'],
  ['未知状态', { status: 'unknown' }],
  ['空结论', { status: 'answered', claims: [] }],
  ['空引用', { status: 'answered', claims: [{ ...claim, sources: [] }] }],
  ['越界编号', { status: 'answered', claims: [{ ...claim, sources: [3] }] }],
  [
    '来源错位',
    {
      status: 'answered',
      claims: [claim, { ...claim, sources: [{ source: 2, quote: spring }] }],
    },
  ],
  [
    '原文伪造',
    {
      status: 'answered',
      claims: [{ ...claim, sources: [{ source: 1, quote: '赠 50 元券。' }] }],
    },
  ],
  [
    '截断金额',
    { status: 'answered', claims: [{ ...claim, sources: [{ source: 1, quote: '0 元券。' }] }] },
  ],
  [
    '空原文',
    { status: 'answered', claims: [{ ...claim, sources: [{ source: 1, quote: ' ' }] }] },
  ],
  ['正文伪造编号', { status: 'answered', claims: [{ ...claim, text: '可领取[99]。' }] }],
]) {
  test(name + ' 整次拒绝，不送复核', async (t) => {
    const { input, requests } = setup(t, invalid, { supported: true })
    await assert.rejects(generateKnowledge(input), /核对/)
    assert.equal(requests.length, 1)
  })
}

for (const [name, verdict] of [
  ['资格被反转', { supported: false }],
  ['缺少判断', {}],
  ['判断类型错误', { supported: 'true' }],
  ['多余输出', { supported: true, note: '未核对' }],
  ['服务异常', new Response('sensitive-error', { status: 503 })],
]) {
  test(name + ' 不得返回草稿或泄露原始错误', async (t) => {
    const wrong = { ...claim, text: '非会员实付 100 元也能领 20 元券。' }
    const { input, requests } = setup(t, { status: 'answered', claims: [wrong] }, verdict)
    await assert.rejects(generateKnowledge(input), (error) => {
      assert.doesNotMatch(error.message, /非会员|sensitive-error|private-/)
      return true
    })
    assert.equal(requests.length, 2)
  })
}

test('复核前撤权会阻止第二次外发，并保留上层权限错误', async (t) => {
  const { input, requests } = setup(t, draft, { supported: true })
  input.before = async (stage) => {
    if (stage === 'verify') throw new Error('撤权')
  }
  await assert.rejects(generateKnowledge(input), /撤权/)
  assert.equal(requests.length, 1)
})

test('仅按当前问题补查，无改写时保持空，禁止带上历史和文档', async (t) => {
  const query = '实付等于100元 领取金额'
  const { input, requests, calls } = setup(t, { query }, { query: null }, { query: ' ' })
  assert.equal(await rewriteKnowledge(input), query)
  assert.equal(await rewriteKnowledge(input), null)
  await assert.rejects(rewriteKnowledge(input))
  assert.equal(calls[0].promptVersion, 'knowledge-rewrite-v1')
  for (const request of requests) {
    assert.deepEqual(JSON.parse(request.messages[1].content), { question })
    assert.doesNotMatch(JSON.stringify(request), /春季|首单|private-/)
  }
})

test('引用过多仅精简一次，重新核权和校验，不能截断证据', async (t) => {
  const overflow = { status: 'answered', claims: [{ ...claim, sources: [1, 2, 3, 4, 5, 6] }] }
  const { input, requests, stages } = setup(t, overflow, draft, { supported: true })
  input.evidence = Array(6).fill(evidence[0])
  const result = await generateKnowledge(input)
  assert.equal(result.citations.length, 1)
  assert.deepEqual(
    stages.map((s) => s[0]),
    ['generate', 'generate', 'verify'],
  )
  assert.deepEqual(JSON.parse(requests[2].messages[1].content).draft, draft)
})

test('复核发现只答了相关话题，要求补查且不输出草稿', async (t) => {
  const { input } = setup(t, draft, { insufficient: true })
  const result = await generateKnowledge(input)
  assert.deepEqual(result, { answer: { status: 'insufficient', claims: [] }, citations: [] })
})
