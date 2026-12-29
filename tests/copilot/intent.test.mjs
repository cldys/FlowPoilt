import test from 'node:test'
import assert from 'node:assert/strict'
import { lab, contracts as c, raiseThreshold } from './fixture.mjs'

function reply(frame, content) {
  frame({ choices: [{ delta: { content }, finish_reason: 'stop' }] })
}
function tool(frame, name, args) {
  const delta = {
    tool_calls: [{ index: 0, function: { name, arguments: JSON.stringify(args) } }],
  }
  frame({ choices: [{ delta, finish_reason: 'tool_calls' }] })
}
async function conversation(t, document, respond) {
  const f = await lab(t)
  const saved = await f.draft(document)
  const session = await f.api('ai/sessions', { workflowId: saved.id })
  const requests = []
  await f.gateway((body, frame) => {
    requests.push(body)
    respond(frame, requests.length, body)
  })
  const send = (instruction) =>
    f.ask(session, { source: 'model', revision: 1, document: saved.document, instruction })
  return { ...f, saved, session, requests, send }
}
const tools = (body) => (body.tools ?? []).map((t) => t.function.name)

test('按本轮意图提供工具，疑问、引用、否定及普通话题不能授权修改', async (t) => {
  const { send, requests, api, saved } = await conversation(t, c.template('recall'), (frame) =>
    reply(frame, '已按问题回答'),
  )
  const questions = [
    ['这个流程有什么问题？', []],
    ['请解释当前流程里的自定义节点', []],
    ['把自定义流程的券面额改为20元', ['propose']],
    ['别把沉睡时间改为90天', []],
    ['请勿把门槛改成80元', []],
    ['只讨论把门槛改为100元，不执行', []],
    ['我已经把面额改为10元了', []],
    ['给我讲讲把券面额改为90元的优缺点', []],
    ['能不能把门槛改为100元', []],
    ['我想问在哪里修改流程', []],
    ['刚才拒绝的那条把金额门槛调到150元的提案说了什么', []],
    ['查一下知识库，券面额调整到100元的依据是什么', ['search_knowledge']],
    ['每笔订单限领一次', ['propose']],
    ['只把券面额改到50元，积分不要改', ['propose']],
    ['如果把 dormant 的未登录天数改成 90 天会怎样？', []],
    ['只解释「把沉睡时间改为90天」对当前画布的影响', []],
    ['不要修改流程，请分析把未登录时间调到90天的风险', []],
    ['给当前流程设计几个用例，检查 90 天的边界', []],
    ['流程怎么改成等待 10 天？', []],
    ['沉睡用户的定义是什么？', ['search_knowledge']],
    ['请查一下文档，会员活动的限领次数是多少？', ['search_knowledge']],
    ['怎么申请发布审批？', ['search_knowledge']],
    ['把 dormant 未登录天数改为 90 天', ['propose']],
    ['把短信内容改为“今天天气怎么样？”', ['propose']],
  ]
  for (const [instruction, expected] of questions) {
    const n = requests.length
    const events = await send(instruction)
    assert.equal(requests.length, n + 1, instruction)
    assert.deepEqual(tools(requests.at(-1)), expected, instruction)
    assert.equal(events.at(-1).type, 'done')
  }
  for (const instruction of [
    '你好！',
    '今天天气怎么样？',
    '明天上海会下雨吗？',
    '今天吃什么？',
  ]) {
    const events = await send(instruction)
    assert.equal(events.at(-1).type, 'done')
    assert.match(
      events
        .filter((e) => e.type === 'text')
        .map((e) => e.text)
        .join(''),
      /流程|编排/,
    )
    assert.equal(events.at(-1).call, undefined)
  }
  assert.equal(requests.length, questions.length)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})

test('空白画布区分问规则、设计用例与描述完整流程', async (t) => {
  const { send, requests } = await conversation(t, c.emptyDocument(), (frame) =>
    reply(frame, '已按问题回答'),
  )
  for (const [instruction, expected] of [
    ['会员注册后发券的条件是什么', ['search_knowledge']],
    ['请查询会员注册后是否发券', ['search_knowledge']],
    ['查询订单支付满100元是否发券', ['search_knowledge']],
    ['帮我查一下会员注册后发券的政策', ['search_knowledge']],
    ['注册后给用户发一张券要注意什么', ['search_knowledge']],
    ['按会员支付满100元发券的流程设计三条用例', []],
    [c.rewardBrief, ['propose']],
    ['帮我创建一个自定义流程，订单支付后发放20元券', ['propose']],
    ['为我创建一个新流程，注册后查询用户是否有订单，给未下单用户发短信', ['propose']],
    ['请在空白画布创建「新人礼」示例流程。注册后发送20元券。', ['propose']],
  ]) {
    await send(instruction)
    assert.deepEqual(tools(requests.at(-1)), expected, instruction)
  }
})

test('拒绝后不延续旧任务，只读追问可用同修订的最近回答，独立请求重新开始', async (t) => {
  const { send, api, requests, db, session } = await conversation(
    t,
    c.template('reward'),
    (frame, n) => {
      if (n === 2) return tool(frame, 'propose', { edit: raiseThreshold })
      reply(frame, '回答标记' + n)
    },
  )
  await send('解释当前流程')
  const proposal = (await send('只把金额门槛调到 150 元')).at(-1)
  assert.ok(proposal.patch)
  await api('ai/proposals/' + proposal.messageId + '/decision', { decision: 'reject' })
  const next = await send('再说明一下当前流程')
  assert.equal(next.at(-1).type, 'done')
  assert.doesNotMatch(JSON.stringify(requests[2].messages), /回答标记1|150 元|核对以下提案/)
  await db.query(
    "INSERT INTO ai_messages(session_id,revision,instruction,source,status,answer) VALUES ($1,2,'其他版本','model','completed','无关内容')",
    [session.id],
  )
  await send('那它的第二步呢？')
  assert.deepEqual(tools(requests[3]), [])
  const follow = requests[3].messages
  assert.match(JSON.stringify(follow), /回答标记3/)
  assert.doesNotMatch(JSON.stringify(follow), /其他版本|无关内容|回答标记1|150 元/)
  await send('请问活动的奖励规则是什么')
  assert.equal(requests[4].messages.length, 2)
  assert.equal(
    (await db.query('SELECT decision FROM ai_messages WHERE proposal IS NOT NULL'))[0].decision,
    'reject',
  )
})

test('只读咨询越界调用被拦截，撤回前文，不检索、不进入节点校验、不污染下一轮', async (t) => {
  const { send, requests, db, api, saved } = await conversation(
    t,
    c.template('recall'),
    (frame, n) => {
      if (n === 3) return reply(frame, '这是流程说明')
      frame({ choices: [{ delta: { content: '已替你修改条件' } }] })
      tool(frame, 'propose', {
        edit: {
          kind: 'configure',
          updates: [
            { nodeId: 'dormant', field: 'when.rules.0.value', value: 90, reason: '不应展示' },
          ],
        },
      })
    },
  )
  for (const question of ['这个流程有什么问题？', '沉睡用户的定义是什么？']) {
    const events = await send(question)
    const error = events.at(-1)
    assert.equal(error.type, 'error')
    assert.match(error.text, /本轮|本次/)
    assert.doesNotMatch(error.text, /条件判断|dormant|returned|请指定|不应展示/)
    assert.ok(events.some((e) => e.type === 'discardText'))
    assert.ok(!events.some((e) => e.patch || e.citations || /校验提案|检索可见/.test(e.text)))
    assert.equal(error.call.status, 'failed')
  }
  assert.deepEqual(
    await db.query('SELECT status,proposal,answer FROM ai_messages'),
    Array(2).fill({ status: 'failed', proposal: null, answer: null }),
  )
  await send('再解释一下')
  assert.equal(requests.length, 3)
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /已替你修改条件|沉睡用户的定义是什么/)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})

test('明确指定沉睡门槛可提出预览，不能借机调整回访条件或猜测含糊目标', async (t) => {
  const { send, api, saved } = await conversation(t, c.template('recall'), (frame, n) => {
    const nodeId = n === 2 ? 'returned' : 'dormant'
    tool(frame, 'propose', {
      edit: {
        kind: 'configure',
        updates: [{ nodeId, field: 'when.rules.0.value', value: 90, reason: '调整天数' }],
      },
    })
  })
  const instruction = '把沉睡时间改为 90 天'
  const proposal = (await send(instruction)).at(-1)
  assert.equal(proposal.type, 'done', proposal.text)
  assert.deepEqual(
    proposal.patch.changes.map((change) => change.nodeId),
    ['dormant'],
  )
  for (const text of [instruction, '把未登录天数改为90天']) {
    const rejected = (await send(text)).at(-1)
    assert.equal(rejected.type, 'error')
    assert.equal(rejected.patch, undefined)
    assert.match(rejected.text, /指定|明确/)
  }
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})
