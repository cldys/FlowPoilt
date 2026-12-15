import test from 'node:test'
import assert from 'node:assert/strict'
import c from '../packages/contracts/dist/index.js'

const {
  nodeTypes,
  createNode,
  workflowNode,
  workflowDocument,
  validateGraph,
  matches,
  registry,
} = c
const invalid = {
  register: { eventId: '伪造' },
  paid: { amount: 10 },
  manual: { user: 'x' },
  condition: { when: { logic: 'or', rules: [] } },
  delay: { duration: -1 },
  until: { at: '2027-02-30' },
  user: { fields: [] },
  orders: { period: 'tomorrow' },
  coupon: { template: '  ' },
  points: { points: 1.5 },
  sms: { message: '' },
  copy: { maxLength: 0 },
  classify: { categories: ['A', 'A'] },
  end: { reason: '' },
}
test('14 个入口的默认值、非法配置和端口', () => {
  assert.equal(nodeTypes.length, 14)
  assert.equal(new Set(nodeTypes.map((k) => registry[k].group)).size, 7)
  for (const k of nodeTypes) {
    const good = createNode(k)
    assert.deepEqual(workflowNode.parse(good), good)
    assert.equal(
      workflowNode.safeParse({ ...good, config: { ...good.config, ...invalid[k] } }).success,
      false,
      k,
    )
    assert.deepEqual(
      registry[k].ports,
      k === 'condition' ? ['yes', 'no'] : k === 'end' ? [] : ['next'],
    )
  }
})
function sample() {
  const nodes = ['manual', 'user', 'condition', 'copy', 'sms', 'end'].map((k) => createNode(k))
  nodes.push(createNode('end', 'stop'))
  nodes[2].config.when = {
    logic: 'and',
    rules: [
      { field: 'user.isMember', operator: 'eq', value: true },
      {
        logic: 'or',
        rules: [
          { field: 'user.level', operator: 'gte', value: 3 },
          { field: 'user.totalFen', operator: 'gte', value: 50000 },
        ],
      },
    ],
  }
  nodes[4].config.message = '提醒 {{copy.text}}'
  const edges = nodes.slice(1, 6).map(({ id }, i) => ({
    source: nodes[i].id,
    sourcePort: i === 2 ? 'yes' : 'next',
    target: id,
  }))
  edges.push({ source: 'condition', sourcePort: 'no', target: 'stop' })
  return {
    definition: { schemaVersion: 1, nodes, edges },
    layout: Object.fromEntries(nodes.map((n, i) => [n.id, { x: i * 50, y: 0 }])),
  }
}
test('E02 组合条件按类型比较并保留嵌套结构', () => {
  const doc = workflowDocument.parse(JSON.parse(JSON.stringify(sample())))
  assert.deepEqual(validateGraph(doc.definition), [])
  const { when } = doc.definition.nodes[2].config
  assert.deepEqual(
    [
      [false, 2, 600],
      [true, 2, 499],
      [true, 2, 500],
      [true, 3, 0],
    ].map(([member, level, yuan]) =>
      matches(when, {
        'user.isMember': member,
        'user.level': level,
        'user.totalFen': yuan * 100,
      }),
    ),
    [false, false, true, true],
  )
})
test('E03 删除 AI 或改成同级分支后定位短信字段', () => {
  const graph = sample().definition
  graph.nodes.splice(3, 1)
  graph.edges.splice(3, 1)
  graph.edges[2].target = 'sms'
  assert.deepEqual(validateGraph(graph), [
    { nodeId: 'sms', field: 'message', message: '上游变量不可用 · copy.text' },
  ])
  graph.nodes.push(createNode('copy'))
  graph.edges.at(-1).target = 'copy'
  graph.edges.push({ source: 'copy', sourcePort: 'next', target: 'stop' })
  assert.equal(validateGraph(graph)[0].field, 'message')
  graph.nodes.find((n) => n.type === 'sms').config.message = '{{user.name}}'
  assert.deepEqual(validateGraph(graph), [])
})
test('E04 分别检出环路、孤点、缺少否分支、汇聚和多个入口', () => {
  for (const [mutate, message] of [
    [(g) => (g.edges[3].target = 'user'), /环路/],
    [(g) => g.nodes.push(createNode('end', 'orphan')), /无法到达/],
    [(g) => g.edges.pop(), /否/],
    [(g) => (g.edges.at(-1).target = 'end'), /汇聚/],
    [(g) => g.nodes.push(createNode('paid')), /只允许/],
  ]) {
    const g = sample().definition
    mutate(g)
    assert(
      validateGraph(g).some((p) => p.nodeId && message.test(p.message)),
      String(message),
    )
  }
})
test('E07 配置类型、协议版本、布局、嵌套上限及连线引用均严格检查', () => {
  for (const mutate of [
    (d) => (d.definition.nodes[2].config.when.rules[1].rules[1].value = '500'),
    (d) => (d.definition.nodes[2].config.when.rules[0].operator = 'lt'),
    (d) =>
      (d.definition.nodes[2].config.when.rules[1].rules[0] = structuredClone(
        d.definition.nodes[2].config.when,
      )),
    (d) => (d.definition.nodes[0].type = 'unknown'),
    (d) => (d.definition.schemaVersion = 2),
    (d) => delete d.layout.copy,
    (d) => d.definition.nodes.push(createNode('manual')),
    (d) => (d.definition.edges[0].target = 'absent'),
    (d) => d.definition.edges.push(d.definition.edges[0]),
    (d) => (d.definition.edges[0].sourcePort = 'no'),
  ]) {
    const d = sample()
    mutate(d)
    assert(!workflowDocument.safeParse(d).success, String(mutate))
  }
})

test('A 至 D 模板分别校验通过，多次复制互不影响且分层边界正确', () => {
  for (const key of Object.keys(c.templateNames)) {
    const first = c.template(key),
      second = c.template(key)
    assert.deepEqual(validateGraph(first.definition), [])
    if (key === 'recall')
      first.definition.nodes.find((n) => n.type === 'classify').config.categories[0] = '变更'
    else first.definition.nodes.find((n) => n.type === 'coupon').config.amountFen = 1
    assert.deepEqual(second, c.template(key))
    assert.notDeepEqual(second, first)
  }
  const g = c.template('levels').definition
  assert.deepEqual(
    [2, 3, 4, 5].map((level) => {
      let id = 'high'
      for (let i = 0; i < 3; i++) {
        const node = g.nodes.find((n) => n.id === id)
        if (node.type === 'coupon') return node.config.amountFen
        const port = matches(node.config.when, { 'user.level': level }) ? 'yes' : 'no'
        id = g.edges.find((e) => e.source === id && e.sourcePort === port).target
      }
    }),
    [1000, 5000, 5000, 10000],
  )
})
