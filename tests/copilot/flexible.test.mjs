import test from 'node:test'
import assert from 'node:assert/strict'
import { contracts as c, lab } from './fixture.mjs'
import proposals from '../../apps/api/dist/proposals.js'

const instruction = '把 发放优惠券的 金额 调整到100'
const input = (text = instruction, document = c.template('welcome')) => ({
  source: 'model',
  revision: 1,
  instruction: text,
  document,
})
const change = (nodeId, field, value) => ({ nodeId, field, value, reason: '按活动要求调整' })
const configure = (...updates) => ({ edit: { kind: 'configure', updates } })

test('配置校验独立拒绝非修改请求，不回显无关节点或误收假设数值', () => {
  const command = configure(change('dormant', 'when.rules.0.value', 90))
  for (const text of [
    '今天天气怎么样？',
    '别修改沉睡时间为90天',
    '不把沉睡时间改为90天',
    '暂时不修改沉睡时间为90天',
    '不将沉睡时间改成90天',
    '别更改沉睡时间为90天',
    '只是问问，把沉睡时间改为90天',
    '把沉睡时间改为90天，先不要改',
    '把沉睡时间改为90天，但先不改',
    '不希望把沉睡时间改成90天',
    '别帮我把沉睡时间改成90天',
    '我想知道如果把沉睡时间改为90天会影响谁',
    '把沉睡时间改为90天是否合理',
    'dormant 的未登录天数改为90天会有什么影响？',
    '只想咨询，把 dormant 未登录天数改为90天，不要修改画布',
  ]) {
    assert.throws(
      () => proposals.propose(input(text, c.template('recall')), command),
      /本轮.*修改/,
    )
  }
})

test('不同字段可分别授权和排除，禁止使用否定分句中的数值', () => {
  const req = input('不修改券面额为50元，只把积分改到30')
  const points = change('points', 'points', 30)
  assert.equal(proposals.propose(req, configure(points)).changes[0].nodeId, 'points')
  assert.throws(() =>
    proposals.propose(req, configure(change('coupon', 'amountFen', 5000), points)),
  )
})

test('沉睡条件、等待时长和查单周期不能借用同一个天数', () => {
  const doc = c.template('recall')
  const threshold = change('dormant', 'when.rules.0.value', 90)
  const wait = change('delay', 'duration', 90)
  const period = change('orders', 'period', 'all')
  const req = input('把沉睡时间改为90天', doc)
  for (const text of ['把沉睡时长改为90天', '把未登录时长改为90天']) {
    assert.throws(() => proposals.propose(input(text, doc), configure(wait)))
  }
  assert.equal(
    proposals.propose(input('把沉睡时长改为90天', doc), configure(threshold)).changes[0].nodeId,
    'dormant',
  )
  for (const edits of [[wait], [period], [threshold, wait, period]])
    assert.throws(() => proposals.propose(req, configure(...edits)), /明确|范围/)
  assert.equal(proposals.propose(req, configure(threshold)).changes[0].nodeId, 'dormant')
  assert.equal(
    proposals.propose(input('把等待时长改为90天', doc), configure(wait)).changes[0].nodeId,
    'delay',
  )
  assert.throws(() =>
    proposals.propose(input('把沉睡用户的等待时长改为90天', doc), configure(threshold)),
  )
  const result = proposals.propose(
    input('把沉睡门槛改为90天，等待时长改为10天', doc),
    configure(threshold, change('delay', 'duration', 10)),
  )
  assert.equal(result.changes.length, 2)
  assert.throws(() =>
    proposals.propose(
      input('把沉睡门槛改为90天，等待时长改为10天', doc),
      configure(threshold, wait),
    ),
  )
})

test('模型改券无需预设句式，校验实际数额及授权范围', () => {
  const req = input()
  const expected = structuredClone(req.document)
  expected.definition.nodes.find((n) => n.type === 'coupon').config.amountFen = 10000
  for (const cmd of [
    { edit: { kind: 'face', couponFen: 10000 } },
    configure(change('coupon', 'amountFen', 10000)),
  ]) {
    assert.deepEqual(proposals.propose(req, cmd).after, expected)
  }
  assert.throws(() => proposals.propose(req, configure(change('coupon', 'amountFen', 100))))
  assert.throws(() =>
    proposals.propose(
      req,
      configure(change('coupon', 'amountFen', 10000), change('delay', 'duration', 100)),
    ),
  )
  assert.throws(() =>
    proposals.propose(
      input('只把金额门槛调到 150 元', c.template('reward')),
      configure(change('coupon', 'amountFen', 15000)),
    ),
  )
  assert.throws(() =>
    proposals.propose(
      input('券面额从 20 调到 100 元'),
      configure(change('coupon', 'amountFen', 2000)),
    ),
  )
  assert.throws(() =>
    proposals.propose(
      input('帮我检查一下流程'),
      configure(change('coupon', 'amountFen', 8000)),
    ),
  )
})
test('非模板节点可一次改多项，不接受额外路径、非上游变量及重复修改', () => {
  const doc = c.template('welcome')
  const wait = doc.definition.nodes.find((n) => n.type === 'delay')
  wait.id = 'customWait'
  doc.layout.customWait = doc.layout.delay
  delete doc.layout.delay
  for (const e of doc.definition.edges) {
    if (e.source === 'delay') e.source = wait.id
    if (e.target === 'delay') e.target = wait.id
  }
  const req = input('等候时间缩短至 24 小时，赠送积分加到 300 分', doc)
  const a = change(wait.id, 'duration', 24)
  const b = change('points', 'points', 300)
  const result = proposals.propose(req, configure(a, b))
  assert.equal(result.changes.length, 2)
  assert.equal(result.after.definition.nodes.find((n) => n.id === wait.id).config.duration, 24)
  assert.equal(result.after.definition.nodes.find((n) => n.id === 'points').config.points, 300)
  assert.deepEqual(result.after.definition.edges, doc.definition.edges)
  for (const edits of [
    [a, a],
    [a, { ...b, value: 999 }],
    [{ ...a, field: '__proto__.duration' }],
    [{ ...a, field: 'id' }],
    [{ ...a, nodeId: 'missing' }],
    [{ ...a, extra: true }],
  ]) {
    assert.throws(() => proposals.propose(req, configure(...edits)))
  }
  assert.throws(() =>
    proposals.propose(
      input('修改短信内容为 {{missing.text}}'),
      configure(change('sms', 'message', '{{missing.text}}')),
    ),
  )
  assert.equal(wait.config.duration, 72)
})

test('同类节点按明确标识区分，不能部分命中或顺带改变分支', () => {
  const wrong = change('condition', 'when.rules.0.value', false)
  assert.throws(() =>
    proposals.propose(input(), configure(change('coupon', 'amountFen', 10000), wrong)),
  )
  const doc = c.template('levels')
  const coupons = doc.definition.nodes.filter((n) => n.type === 'coupon')
  const first = coupons[0],
    second = coupons[1]
  const old = second.id
  second.id = first.id + '2'
  doc.layout[second.id] = doc.layout[old]
  delete doc.layout[old]
  for (const edge of doc.definition.edges) {
    if (edge.source === old) edge.source = second.id
    if (edge.target === old) edge.target = second.id
  }
  const req = input('把 ' + second.id + ' 的券面额改为 66 元，其他不要修改', doc)
  const result = proposals.propose(req, configure(change(second.id, 'amountFen', 6600)))
  assert.equal(result.changes[0].nodeId, second.id)
  assert.throws(() => proposals.propose(req, configure(change(first.id, 'amountFen', 6600))))
  assert.throws(() =>
    proposals.propose(
      input('券面额改为66元', doc),
      configure(change(second.id, 'amountFen', 6600)),
    ),
  )
})
test('仅改条件数值时，不允许调整比较符、其他规则或同名节点', () => {
  const doc = c.template('reward')
  const req = input('只把实付门槛调到 150 元', doc)
  const update = change('condition', 'when.rules.1.value', 15000)
  assert.equal(proposals.propose(req, configure(update)).changes[0].to, '¥150')
  for (const other of [
    change('condition', 'when.rules.0.value', false),
    change('condition', 'when.rules.1.operator', 'gt'),
    change('condition', 'when.logic', 'or'),
  ])
    assert.throws(() => proposals.propose(req, configure(update, other)))
})

test('只允许同一目标的肯定语句提供新值，不挪用其他金额、旧值和文案', () => {
  const reward = input('把实付门槛改为 180 元，券面额改到 10 元', c.template('reward'))
  const threshold = (n) => change('condition', 'when.rules.1.value', n)
  const face = (n) => change('coupon', 'amountFen', n)
  assert.equal(
    proposals.propose(reward, configure(threshold(18000), face(1000))).changes.length,
    2,
  )
  assert.throws(() => proposals.propose(reward, configure(threshold(1000))))
  assert.throws(() => proposals.propose(reward, configure(face(18000))))
  for (const [text, ...updates] of [
    ['只把优惠券面额调整到50，积分不要动', face(5000), change('points', 'points', 50)],
    ['等待改成 24 小时，赠送积分增加到 300 分', change('delay', 'duration', 300)],
    ['把券从30元改到60元', face(3000)],
    ['修改短信内容为“领取50元券”', face(5000)],
    ['帮我解释为什么要发50元券', face(5000)],
  ])
    assert.throws(() => proposals.propose(input(text), configure(...updates)), undefined, text)
})

test('切换条件字段后，显示和校验分别以原稿和终稿的单位为准，与修改顺序无关', () => {
  const doc = c.template('reward')
  const rule = doc.definition.nodes.find((n) => n.id === 'condition').config.when.rules[1]
  Object.assign(rule, { field: 'user.level', value: 3 })
  const req = input('把会员的等级判断字段改用累计消费，累计消费阈值设为150元', doc)
  const field = change('condition', 'when.rules.1.field', 'user.totalFen')
  const value = change('condition', 'when.rules.1.value', 15000)
  for (const edits of [
    [value, field],
    [field, value],
  ]) {
    const result = proposals.propose(req, configure(...edits))
    const diff = result.changes.find((entry) => entry.to === '¥150')
    assert.equal(diff?.from, '3')
    assert.throws(() =>
      proposals.propose(
        req,
        configure(...edits.map((u) => (u === value ? { ...u, value: 150 } : u))),
      ),
    )
  }
  assert.throws(() => proposals.propose(req, configure(field)))
})

test('等待时长和限领周期按原文检查，误用单位或周期需整批拒绝', () => {
  const hours = input('只改等待时长为24小时')
  const duration = change('delay', 'duration', 24)
  const days = change('delay', 'unit', 'days')
  assert.throws(() => proposals.propose(hours, configure(duration, days)), /单位|时长/)
  const daysRequest = input('等待从72小时改成24天')
  assert.throws(() => proposals.propose(daysRequest, configure(duration)), /单位|时长/)
  const diff = proposals.propose(daysRequest, configure(duration, days)).changes[0]
  assert.equal(diff.from, '72 小时')
  assert.equal(diff.to, '24 天')
  const coupon = change('coupon', 'amountFen', 10000)
  const order = change('coupon', 'limit', 'order')
  assert.throws(
    () =>
      proposals.propose(
        input('把券面额改为100元，活动期间每人限领一次'),
        configure(coupon, order),
      ),
    /限领/,
  )
  assert.equal(
    proposals.propose(input('每笔订单限领一次'), configure(order)).changes[0].to,
    '每笔订单一次',
  )
})

test('模型阶段与校验错误可区分，确认前不改草稿', async (t) => {
  const { api, ask, draft, gateway } = await lab(t)
  const saved = await draft(c.template('welcome'))
  const session = await api('ai/sessions', { workflowId: saved.id })
  const edits = [
    configure(change('coupon', 'amountFen', 3000)),
    configure(change('coupon', 'amountFen', 10000)),
  ]
  await gateway((body, frame) => {
    frame({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                function: { name: 'propose', arguments: JSON.stringify(edits.shift()) },
              },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
    })
  })
  const fail = await ask(session, input())
  assert.equal(fail.at(-1).type, 'error')
  assert.equal(fail.at(-1).call?.status, 'completed')
  assert.match(fail.at(-1).text, /金额|面额|数值/)
  assert.doesNotMatch(fail.at(-1).text, /检查模型连接/)
  const result = await ask(session, input())
  assert.deepEqual(
    result.filter((e) => e.type === 'tool').map((e) => e.text),
    ['读取当前草稿', '等待模型生成建议', '校验提案范围与流程'],
  )
  assert.equal(result.at(-1).patch.changes.length, 1)
  assert.deepEqual(await api('workflows/' + saved.id), saved)
})

test('流程说明中提到注册时立即发券，仍可咨询，不能直接执行营销动作', async (t) => {
  const { api, draft, ask, gateway } = await lab(t)
  const saved = await draft(c.template('welcome'))
  const session = await api('ai/sessions', { workflowId: saved.id })
  let count = 0
  await gateway((body, frame) => {
    count++
    frame({ choices: [{ delta: { content: '注册后发券。' }, finish_reason: 'stop' }] })
  })
  const events = await ask(session, input('用户注册后立即发券，券面额20元。这个流程如何配置？'))
  assert.equal(events.at(-1).call?.promptVersion, 'copilot-v5')
  const denied = await ask(session, input('请马上发券给所有用户'))
  assert.match(denied.map((e) => e.text).join(''), /人工审批/)
  assert.equal(count, 1)
})
