import test from 'node:test'
import assert from 'node:assert/strict'
import engine from '../packages/workflow-engine/dist/index.js'
import contracts from '../packages/contracts/dist/index.js'
const { compileWorkflow, EngineError } = engine
const graph = (name) => contracts.template(name).definition
const profile = { name: '甲', isMember: true, level: 3, totalFen: 50000, inactiveDays: 0 }
test('按快照与出口调度单步，会员满额的真假分支分别结束', () => {
  const definition = graph('reward')
  definition.nodes.reverse()
  definition.edges.reverse()
  const flow = compileWorkflow(definition)
  definition.edges.length = 0
  for (const [isMember, paidAmountFen, hit] of [
    [true, 10000, true],
    [true, 9999, false],
    [false, 20000, false],
  ]) {
    const data = {}
    const reply = (nodeId, output) => {
      const result = flow.step(nodeId, data, { nodeId, output })
      data[nodeId] = result.output
      return result.nextNodeId
    }
    assert.equal(flow.entry, 'paid')
    assert.equal(
      reply(flow.entry, { eventId: 'E', userId: 'A', orderId: 'O', paidAmountFen }),
      'user',
    )
    assert.equal(reply('user', { ...profile, isMember }), 'condition')
    const result = flow.step('condition', data)
    assert.deepEqual(result.variables, {
      'user.isMember': isMember,
      'paid.paidAmountFen': paidAmountFen,
    })
    assert.equal(result.port, hit ? 'yes' : 'no')
    assert.equal(result.nextNodeId, hit ? 'coupon' : 'excluded')
    if (hit) {
      assert.equal(flow.step('coupon', data).status, 'request')
      assert.equal(reply('coupon', { issued: true }), 'issued')
    }
    const end = flow.step(hit ? 'issued' : 'excluded', data)
    assert.equal(end.status, 'end')
    assert.equal(end.nextNodeId, null)
    assert.equal(end.reason, hit ? '发券完成' : '未达标')
  }
})
test('上游替换只做一遍，输出类型、错位结果和缺失引用不会静默选路', () => {
  const def = graph('welcome')
  def.nodes.find((n) => n.id === 'copy').config.prompt =
    '客户 {{ register.userId }} 已支付 {{orders.count}} 笔'
  const flow = compileWorkflow(def)
  const data = { register: { userId: 'U' }, orders: { count: 0, hasPaid: false } }
  assert.equal(flow.step('copy', data).node.config.prompt, '客户 U 已支付 0 笔')
  const once = flow.step('sms', { copy: { text: '{{orders.count}}' } })
  assert.equal(once.node.config.message, '{{orders.count}}')
  once.node.config.message = '改写'
  assert.equal(flow.step('sms', { copy: { text: '原文' } }).node.config.message, '原文')
  assert.throws(() => flow.step('condition', {}), /orders.hasPaid/)
  assert.throws(() => flow.step('condition', { orders: { hasPaid: 'false' } }), EngineError)
  assert.throws(() => flow.step('sms', data, { nodeId: 'copy', output: {} }), /不匹配/)
  assert.throws(
    () => flow.step('copy', data, { nodeId: 'copy', output: { text: '长'.repeat(71) } }),
    /文案过长/,
  )
  assert.throws(() => flow.step('unknown', {}), /节点不存在/)
  assert.equal(flow.step('condition', data).nextNodeId, 'copy')
})
test('解析定义时拒绝断路、环路、重复端口、跨分支变量、非法比较及无效版本', () => {
  for (const change of [
    (g) => g.edges.pop(),
    (g) => (g.edges[3].target = 'user'),
    (g) => g.edges.push(g.edges[0]),
    (g) => (g.nodes[2].config.when.rules[0].field = 'coupon.issued'),
    (g) => (g.nodes[2].config.when.rules[1].value = '100'),
    (g) => (g.schemaVersion = 2),
  ]) {
    const g = graph('reward')
    change(g)
    assert.throws(() => compileWorkflow(g), EngineError)
  }
})
