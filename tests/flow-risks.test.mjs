import assert from 'node:assert/strict'
import test from 'node:test'
import { flowRisks } from '../apps/web/src/editor/flow-risks.ts'
import {
  createNode,
  template,
  validateGraph,
  workflowDefinition,
} from '../packages/contracts/dist/index.js'

function path(...nodes) {
  const steps = [...nodes, createNode('end')]
  return {
    schemaVersion: 1,
    nodes: steps,
    edges: steps.slice(1).map((n, i) => ({
      source: steps[i].id,
      sourcePort: 'next',
      target: n.id,
    })),
  }
}

function check(graph, now = Date.parse('2026-12-28T00:00:00Z')) {
  const before = structuredClone(graph)
  workflowDefinition.parse(graph)
  assert.deepEqual(validateGraph(graph), [])
  const results = flowRisks(graph, now)
  assert.deepEqual(graph, before)
  for (const result of results) {
    assert.ok(result.title && result.impact && result.advice)
    assert.ok(graph.nodes.some((node) => node.id === result.nodeId))
    if (result.relatedId) assert.ok(graph.nodes.some((node) => node.id === result.relatedId))
  }
  return results
}

test('严格金额门槛与按日限领给出相邻分币、跨日复购及调整建议', () => {
  const graph = template('reward').definition
  graph.nodes.find((n) => n.type === 'condition').config.when.rules[1].operator = 'gt'
  graph.nodes.find((n) => n.type === 'coupon').config.limit = 'day'
  const findings = check(graph)
  assert.deepEqual(
    findings.map((r) => [r.nodeId, r.level]),
    [
      ['condition', 'risk'],
      ['coupon', 'risk'],
    ],
  )
  const [amount, coupon] = findings
  assert.match(amount.impact, /实付金额.*100 元.*不满足/)
  assert.match(amount.advice, /大于等于.*99.99.*100.01/)
  assert.match(coupon.impact, /跨日.*再.*领/)
  assert.match(coupon.advice, /活动期间每人一次/)
})

test('嵌套的累计消费条件保留分币精度，不能把单项结果当作整个或分支的结果', () => {
  const graph = template('reward').definition
  const { when } = graph.nodes.find((n) => n.type === 'condition').config
  when.rules[1] = {
    logic: 'or',
    rules: [
      { field: 'user.totalFen', operator: 'lt', value: 9999 },
      { field: 'user.level', operator: 'gte', value: 3 },
    ],
  }
  const [boundary] = check(graph)
  assert.match(boundary.impact, /累计消费.*99.99 元.*不满足.*该项/)
  assert.match(boundary.advice, /小于等于.*99.98.*100 元/)
})

test('按单限领取决于触发器，非支付事件按事件编号判重', () => {
  const coupon = createNode('coupon')
  coupon.config.limit = 'order'
  assert.match(check(path(createNode('manual'), coupon))[0].impact, /事件编号/)
  assert.match(check(path(createNode('paid'), coupon))[0].impact, /不同订单/)
})

test('标准模板无高风险，互斥的分层奖励不会被当作重复发放', () => {
  for (const name of ['welcome', 'reward', 'levels', 'recall', 'bundle']) {
    const results = check(template(name).definition)
    assert.deepEqual(
      results.filter((r) => r.level === 'risk'),
      [],
      name,
    )
  }
  assert.equal(check(template('reward').definition)[0].level, 'suggestion')
  assert.deepEqual(check(template('levels').definition), [])
})

test('重复积分显示累计成本，连续短信提供合并建议，节点顺序不影响路径', () => {
  const graph = path(
    createNode('manual'),
    createNode('points'),
    createNode('sms'),
    createNode('points', 'more'),
    createNode('sms', 'again'),
  )
  graph.nodes.reverse()
  const results = check(graph)
  const points = results.find((r) => r.nodeId === 'more')
  const sms = results.find((r) => r.nodeId === 'again')
  assert.equal(points?.relatedId, 'points')
  assert.match(points.impact, /200 积分/)
  assert.equal(sms?.relatedId, 'sms')
  assert.match(sms.advice, /合并/)
})

test('同模板同周期发券会被限领拦截，不同周期有重复发放风险', () => {
  const second = createNode('coupon', 'second')
  const graph = path(createNode('paid'), createNode('coupon'), second)
  const duplicate = check(graph).find((r) => r.relatedId === 'coupon')
  assert.equal(duplicate?.nodeId, 'second')
  assert.match(duplicate.impact, /拦截/)
  second.config.limit = 'day'
  const separate = check(graph).find((r) => r.relatedId === 'coupon')
  assert.ok(separate)
  assert.match(separate.impact, /重复领取/)
  second.config.template = '运费券'
  assert.ok(!check(graph).some((r) => r.relatedId === 'coupon'))
})

test('直接跟在发券之后的动作不会因领券失败而自动停止', () => {
  for (const type of ['points', 'sms']) {
    const results = check(path(createNode('manual'), createNode('coupon'), createNode(type)))
    const dependent = results.find((r) => r.nodeId === type)
    assert.equal(dependent?.relatedId, 'coupon')
    assert.match(dependent.impact, /库存不足/)
    assert.match(dependent.advice, /已发券/)
  }
})

test('等待后引用旧查询显示过期风险，改用新结果后消失', () => {
  const graph = template('recall').definition
  graph.nodes.find((n) => n.id === 'returned').config.when.rules[0].field = 'user.inactiveDays'
  const old = check(graph).find((r) => r.nodeId === 'returned')
  assert.equal(old?.relatedId, 'user')
  assert.match(old.impact, /未登录天数/)
  assert.match(old.advice, /重新查询/)
  graph.nodes.find((n) => n.id === 'returned').config.when.rules[0].field = 'after.inactiveDays'
  assert.deepEqual(check(graph), [])
})

test('等待后短信和 AI 提示词中的过期变量按来源定位', () => {
  for (const type of ['sms', 'copy', 'classify']) {
    const target = createNode(type)
    target.config[type === 'sms' ? 'message' : 'prompt'] = '已支付 {{ orders.count }} 笔'
    const stale = check(
      path(createNode('manual'), createNode('orders'), createNode('delay'), target),
    )
    assert.equal(stale.find((r) => r.nodeId === type)?.relatedId, 'orders')
  }
})

test('检查等待时间冲突与超出范围，避免对已经跳过的等待误报过期查询', () => {
  const at = createNode('until')
  at.config.at = '2026-12-28T08:00:00+08:00'
  const sms = createNode('sms')
  sms.config.message = '当前等级 {{user.level}}'
  const findings = check(path(createNode('manual'), createNode('user'), at, sms))
  assert.deepEqual(
    findings.map((r) => r.nodeId),
    ['until'],
  )
  assert.match(findings[0].impact, /不会等待/)
  at.config.at = '2026-12-29T00:00:00Z'
  const delay = createNode('delay')
  const skipped = check(path(createNode('manual'), delay, at))
  assert.ok(skipped.some((r) => r.nodeId === 'until' && /不会等待/.test(r.impact)))
  delay.config = { duration: 999999999, unit: 'days' }
  assert.ok(check(path(createNode('manual'), delay)).some((r) => /超出/.test(r.impact)))
})

test('任一满足可能绕过会员或金额门槛，不误报不同组的条件', () => {
  const graph = template('reward').definition
  const { when } = graph.nodes.find((n) => n.type === 'condition').config
  when.logic = 'or'
  const risk = check(graph).find((r) => r.level === 'risk')
  assert.ok(risk)
  assert.match(risk.impact, /非会员/)
  assert.match(risk.advice, /全部满足/)
  when.logic = 'and'
  when.rules[1] = {
    logic: 'or',
    rules: [when.rules[1], { field: 'user.level', operator: 'gt', value: 5 }],
  }
  assert.ok(!check(graph).some((r) => r.level === 'risk'))
})

test('按分判断同组金额条件是否有交集，包含边界和任一满足时不误报', () => {
  const graph = template('reward').definition
  const { when } = graph.nodes.find((n) => n.type === 'condition').config
  const high = { field: 'paid.paidAmountFen', operator: 'lt', value: 10001 }
  when.rules = [{ logic: 'and', rules: [{ ...when.rules[1], operator: 'gt' }, high] }]
  assert.ok(check(graph).some((r) => /无法同时满足/.test(r.impact)))
  high.operator = 'lte'
  assert.ok(!check(graph).some((r) => /无法同时满足/.test(r.impact)))
  high.operator = 'lt'
  when.rules[0].logic = 'or'
  assert.ok(!check(graph).some((r) => /无法同时满足/.test(r.impact)))
})

test('分类候选不含目标值时提示分支失效，更新为允许值后消失', () => {
  const graph = template('recall').definition
  const rule = graph.nodes.find((n) => n.id === 'returned').config.when.rules[0]
  Object.assign(rule, { field: 'classify.category', operator: 'eq', value: '贵宾' })
  const [issue] = check(graph)
  assert.equal(issue?.relatedId, 'classify')
  assert.match(issue.impact, /贵宾.*不成立/)
  assert.match(issue.advice, /高频/)
  rule.value = '高频'
  assert.deepEqual(check(graph), [])
})

test('注册后长时间等待可能漏查早期支付，按注册时间查询后解除', () => {
  const delay = createNode('delay')
  delay.config = { duration: 31, unit: 'days' }
  const orders = createNode('orders')
  orders.config.period = 'last30days'
  const graph = path(createNode('register'), delay, orders)
  const [issue] = check(graph)
  assert.equal(issue?.nodeId, 'orders')
  assert.match(issue.impact, /30 天/)
  assert.match(issue.advice, /自注册以来/)
  orders.config.period = 'sinceRegistration'
  assert.deepEqual(check(graph), [])
})

test('累计消费可超过单笔实付上限，重复比较只给一次建议', () => {
  const graph = template('reward').definition
  const { when } = graph.nodes.find((n) => n.type === 'condition').config
  const amount = {
    field: 'user.totalFen',
    operator: 'gt',
    value: 2147483648,
  }
  when.rules = [amount, { logic: 'or', rules: [amount] }]
  const findings = check(graph)
  assert.equal(findings.length, 1)
  assert.match(findings[0].advice, /多笔订单.*21474836\.47、21474836\.48、21474836\.49 元/)
})

test('实付上限内可恰好达标，但不建议使用超限订单仿真', () => {
  const graph = template('reward').definition
  const { when } = graph.nodes.find((n) => n.type === 'condition').config
  const rule = when.rules[1]
  rule.value = 2147483647
  const [boundary] = check(graph)
  assert.equal(boundary.level, 'suggestion')
  assert.match(boundary.advice, /21474836\.46、21474836\.47 元/)
  assert.doesNotMatch(boundary.advice, /21474836\.48/)
  rule.value++
  const [never] = check(graph)
  assert.equal(never.level, 'risk')
  assert.match(never.impact, /实付金额.*21474836\.47.*不成立/)
  assert.doesNotMatch(never.advice, /21474836\.4[89]/)
})

function split(when) {
  const condition = createNode('condition')
  condition.config.when = when
  const graph = path(
    createNode('paid'),
    createNode('points'),
    condition,
    createNode('points', 'yesPoints'),
  )
  graph.edges.find((e) => e.source === 'condition').sourcePort = 'yes'
  graph.nodes.push(createNode('points', 'noPoints'), createNode('end', 'otherEnd'))
  graph.edges.push(
    { source: 'condition', sourcePort: 'no', target: 'noPoints' },
    { source: 'noPoints', sourcePort: 'next', target: 'otherEnd' },
  )
  return graph
}

test('不可达的积分节点不报重复赠送，可达分支仍保留提示', () => {
  const field = 'paid.paidAmountFen'
  const low = { field, operator: 'lt', value: 0 }
  for (const rules of [
    [low],
    [{ field, operator: 'gt', value: 2147483647 }],
    [
      { field, operator: 'gte', value: 5 },
      { field, operator: 'lt', value: 5 },
    ],
  ]) {
    const findings = check(split({ logic: 'and', rules }))
    assert.ok(findings.some((r) => r.nodeId === 'condition' && r.level === 'risk'))
    assert.deepEqual(
      findings.filter((r) => r.relatedId === 'points').map((r) => r.nodeId),
      ['noPoints'],
    )
  }
  const always = check(
    split({ logic: 'and', rules: [{ field, operator: 'lt', value: 2147483648 }] }),
  )
  assert.deepEqual(
    always.filter((r) => r.relatedId === 'points').map((r) => r.nodeId),
    ['yesPoints'],
  )
})

test('嵌套任一满足中的子组无交集，保留另一条件可以触发的路径', () => {
  const field = 'paid.paidAmountFen'
  const conflict = {
    logic: 'and',
    rules: [
      { field, operator: 'gt', value: 100 },
      { field, operator: 'lt', value: 100 },
    ],
  }
  const graph = split({
    logic: 'or',
    rules: [conflict, { field, operator: 'gt', value: 1000 }],
  })
  assert.deepEqual(
    check(graph)
      .filter((r) => r.relatedId === 'points')
      .map((r) => r.nodeId),
    ['yesPoints', 'noPoints'],
  )
})

test('延时溢出后续短信无法触达，不报连续发送', () => {
  const delay = createNode('delay')
  delay.config = { duration: 999999999, unit: 'days' }
  const graph = path(createNode('manual'), createNode('sms'), delay, createNode('sms', 'again'))
  assert.deepEqual(
    check(graph).map((r) => r.nodeId),
    ['delay'],
  )
})

test('上游金额分支限制下游，同一笔实付不可能既满 100 元又不足 100 元', () => {
  const field = 'paid.paidAmountFen'
  const rule = { field, operator: 'lt', value: 10000 }
  const graph = split({ logic: 'and', rules: [rule] })
  const gate = createNode('condition', 'gate')
  gate.config.when = { logic: 'and', rules: [{ field, operator: 'gte', value: 10000 }] }
  graph.nodes.push(gate, createNode('end', 'excluded'))
  graph.edges[0].target = 'gate'
  graph.edges.push(
    { source: 'gate', sourcePort: 'yes', target: 'points' },
    { source: 'gate', sourcePort: 'no', target: 'excluded' },
  )
  const repeated = () =>
    check(graph)
      .filter((r) => r.relatedId === 'points')
      .map((r) => r.nodeId)
  assert.deepEqual(repeated(), ['noPoints'])
  const conflict = check(graph).find((r) => r.relatedId === 'gate')
  assert.match(conflict.impact, /「是」.*无法到达/)
  rule.operator = 'lte'
  assert.deepEqual(repeated(), ['yesPoints', 'noPoints'])
  rule.operator = 'gte'
  assert.deepEqual(repeated(), ['yesPoints'])
  graph.edges.find((e) => e.source === 'gate' && e.target === 'points').sourcePort = 'no'
  graph.edges.find((e) => e.target === 'excluded').sourcePort = 'yes'
  assert.deepEqual(repeated(), ['noPoints'])

  // A nearer comparison on the same field need not be the conflicting one.
  const middle = createNode('condition', 'middle')
  middle.config.when = { logic: 'and', rules: [{ field, operator: 'gt', value: 100 }] }
  graph.nodes.push(middle, createNode('end', 'tooLow'))
  graph.edges.find((e) => e.target === 'points').target = 'middle'
  graph.edges.push(
    { source: 'middle', sourcePort: 'yes', target: 'points' },
    { source: 'middle', sourcePort: 'no', target: 'tooLow' },
  )
  assert.equal(check(graph).find((r) => r.title === '与上游条件冲突')?.relatedId, 'gate')
})

function twoGates() {
  const graph = template('reward').definition
  const first = graph.nodes.find((n) => n.type === 'condition')
  const second = createNode('condition', 'again')
  second.config.when = {
    logic: 'and',
    rules: [{ field: 'user.isMember', operator: 'eq', value: false }],
  }
  graph.nodes.find((n) => n.id === 'coupon').config.limit = 'day'
  graph.nodes.push(second, createNode('end', 'other'))
  graph.edges.find((e) => e.target === 'coupon').target = 'again'
  graph.edges.push(
    { source: 'again', sourcePort: 'yes', target: 'coupon' },
    { source: 'again', sourcePort: 'no', target: 'other' },
  )
  return { graph, first, second }
}

test('上游任选其一不能推出全部条件，同一查询结果的互斥会员身份能阻止误报', () => {
  const { graph, first } = twoGates()
  assert.ok(!check(graph).some((r) => r.nodeId === 'coupon'))
  first.config.when.logic = 'or'
  assert.ok(check(graph).some((r) => r.nodeId === 'coupon'))
})

test('未登录天数可含小数，超过 30 天且不足 31 天仍可发券', () => {
  const { graph, first, second } = twoGates()
  const field = 'user.inactiveDays'
  first.config.when.rules = [{ field, operator: 'gt', value: 30 }]
  second.config.when.rules = [{ field, operator: 'lt', value: 31 }]
  assert.ok(check(graph).some((r) => r.nodeId === 'coupon'))
  second.config.when.rules[0].value = 30
  assert.ok(!check(graph).some((r) => r.nodeId === 'coupon'))
})
