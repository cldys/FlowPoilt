import test from 'node:test'
import assert from 'node:assert/strict'
import { emptyDocument, template } from '../../packages/contracts/dist/index.js'
import { propose } from '../../apps/api/dist/proposals.js'

const instruction = '订单支付满 25.99 元赠送 27 积分，否则发 7.1 元折扣券，每人每天限一次。'
const definition = {
  nodes: [
    { id: 'order', type: 'paid', config: {} },
    {
      id: 'price',
      type: 'condition',
      config: {
        when: {
          logic: 'and',
          rules: [{ field: 'order.paidAmountFen', operator: 'gte', value: 2599 }],
        },
      },
    },
    {
      id: 'small',
      type: 'coupon',
      config: { template: '折扣券', amountFen: 710, limit: 'day' },
    },
    { id: 'large', type: 'points', config: { points: 27 } },
    { id: 'a', type: 'end', config: { reason: '已送积分' } },
    { id: 'b', type: 'end', config: { reason: '发券流程结束' } },
  ],
  edges: [
    { source: 'price', sourcePort: 'no', target: 'small' },
    { source: 'order', sourcePort: 'next', target: 'price' },
    { source: 'small', sourcePort: 'next', target: 'b' },
    { source: 'price', sourcePort: 'yes', target: 'large' },
    { source: 'large', sourcePort: 'next', target: 'a' },
  ],
}
function create(graph, document = emptyDocument(), text = instruction) {
  return propose(
    { instruction: text, document, revision: 2, source: 'model' },
    { edit: { kind: 'create', definition: graph } },
  )
}
test('空画布生成非预设活动，保留完整分支并预览各项配置', () => {
  const doc = emptyDocument()
  const result = create(definition, doc)
  assert.deepEqual(doc, emptyDocument())
  assert.equal(result.revision, 2)
  assert.deepEqual(result.after.definition, { schemaVersion: 1, ...definition })
  const { layout } = result.after
  assert.ok(layout.small.x - layout.large.x >= 230)
  assert.equal(layout.a.x, layout.large.x)
  for (const edge of definition.edges) {
    assert.ok(layout[edge.target].y - layout[edge.source].y >= 100)
  }
  assert.equal(result.changes.length, 6)
  const info = (id) => result.changes.find((change) => change.nodeId === id).to
  assert.match(info('price'), /25\.99.*是.*large.*否.*small/)
  assert.match(info('large'), /27.*积分/)
  assert.match(info('small'), /折扣券.*7\.1.*每天/)
})

test('新图拒绝与明确限领周期或等待时长冲突的配置', () => {
  const bad = structuredClone(definition)
  bad.nodes[2].config.limit = 'order'
  assert.throws(() => create(bad), /限领/)
  const delay = registration({ type: 'delay', config: { duration: 24, unit: 'days' } })
  assert.throws(() => create(delay, emptyDocument(), '注册后等待24小时，然后结束'), /时长|单位/)
})

test('新图禁止替换当前画布、指定布局或绕过连线和变量校验', () => {
  assert.throws(() => create(definition, template('welcome')), /空白/)
  assert.throws(() => create({ ...definition, layout: {} }), /结构|格式/)
  assert.throws(() => create({ ...definition, edges: definition.edges.slice(1) }), /连接|到达/)
  const bad = structuredClone(definition)
  bad.nodes[1].config.when.rules[0].field = 'unknown.hasPaid'
  assert.throws(() => create(bad), /变量/)
})

test('禁止把实付门槛或时间数字当作额外权益金额', () => {
  const bad = structuredClone(definition)
  bad.nodes[2].config.amountFen = 2599
  assert.throws(() => create(bad), /面额/)
  assert.throws(
    () =>
      create(definition, emptyDocument(), '支付满 25.99 元后等 27 分钟，否则送 7.1 元折扣券。'),
    /积分/,
  )
})

test('拒绝模型杜撰门槛、拿门槛充当券面额或同一分支重复发放', () => {
  const graph = structuredClone(definition)
  graph.nodes[1].config.when.rules[0].value = 2500
  assert.throws(() => create(graph), /门槛|金额/)

  const reward = template('reward').definition
  reward.nodes.find((n) => n.id === 'coupon').config.amountFen = 10000
  assert.throws(() => create(reward, emptyDocument(), '会员支付满100元发券。'), /面额/)

  const repeated = structuredClone(definition)
  repeated.nodes.push({ id: 'extra', type: 'points', config: { points: 27 } })
  repeated.edges.find((e) => e.source === 'large').target = 'extra'
  repeated.edges.push({ source: 'extra', sourcePort: 'next', target: 'a' })
  assert.throws(() => create(repeated), /积分/)
})

test('多级分支使用独立位置，允许同一权益出现在互斥路径', () => {
  const levels = template('levels').definition
  levels.nodes.find((n) => n.id === 'standard').config.amountFen = 1000
  const result = create(
    levels,
    emptyDocument(),
    '手动触发，等级至少5的会员发100元券，其他等级均发10元券。',
  )
  const { premium, medium, standard, base } = result.after.layout
  assert.ok(premium.x < standard.x && standard.x < medium.x && medium.x < base.x)
})

function registration(...actions) {
  const nodes = [
    { id: 'start', type: 'register', config: {} },
    ...actions.map((action, i) => ({ id: 'step' + i, ...action })),
    { id: 'finish', type: 'end', config: { reason: '结束' } },
  ]
  const edges = nodes.slice(1).map((node, i) => ({
    source: nodes[i].id,
    sourcePort: 'next',
    target: node.id,
  }))
  return { nodes, edges }
}
const sms = { type: 'sms', config: { message: '欢迎加入' } }

test('咨询和未授权的触发方式不能被模型转成新活动', () => {
  const graph = registration(sms)
  for (const text of [
    '帮我解释可用节点',
    '帮我解释注册后发送短信的流程',
    '手动启动，发送短信',
    '发送欢迎短信',
  ]) {
    assert.throws(() => create(graph, emptyDocument(), text), /触发|创建|生成/)
  }
})

test('拒绝未经授权、明确排除及同一路径多余的触达', () => {
  const graph = registration(sms)
  for (const text of [
    '用户注册后等待24小时后结束，不要发短信',
    '注册后结束',
    '注册后生成短信文案，不发送',
    '用户注册触发后生成短信文案',
    '注册后向用户发送站内通知',
  ]) {
    assert.throws(() => create(graph, emptyDocument(), text), /短信/)
  }
  const text = '新用户注册后发送一条短信“欢迎加入”'
  assert.equal(create(graph, emptyDocument(), text).after.definition.nodes[1].type, 'sms')
  assert.throws(() => create(registration(sms, sms), emptyDocument(), text), /短信/)
})

test('明确排除的券、积分及短信文案中的金额不构成发放依据', () => {
  const coupon = {
    type: 'coupon',
    config: { template: '新人礼', amountFen: 2000, limit: 'campaign' },
  }
  const points = { type: 'points', config: { points: 35 } }
  assert.throws(
    () => create(registration(coupon), emptyDocument(), '注册后结束，不发20元券'),
    /面额|发券/,
  )
  assert.throws(
    () => create(registration(points), emptyDocument(), '注册后不赠送35积分'),
    /积分/,
  )
  assert.throws(
    () => create(registration(coupon), emptyDocument(), '新用户注册后发送短信“限时赠送20元券”'),
    /面额|发券/,
  )
})

test('支付触发后的领券金额与消费门槛分开验证', () => {
  const graph = {
    nodes: [
      { id: 'paid', type: 'paid', config: {} },
      {
        id: 'offer',
        type: 'coupon',
        config: { template: '交易礼', amountFen: 500, limit: 'order' },
      },
      { id: 'finish', type: 'end', config: { reason: '结束' } },
    ],
    edges: [
      { source: 'paid', sourcePort: 'next', target: 'offer' },
      { source: 'offer', sourcePort: 'next', target: 'finish' },
    ],
  }
  const result = create(graph, emptyDocument(), '每单支付后领一张5元券')
  assert.match(result.changes[1].to, /5 元.*每笔订单/)
  assert.throws(() => create(graph, emptyDocument(), '每单金额达到5元赠券'), /面额/)
})
