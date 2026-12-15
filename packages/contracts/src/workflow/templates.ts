import {
  createNode,
  emptyDocument,
  workflowDocument,
  type Comparison,
  type NodeType,
  type Port,
  type WorkflowNode,
} from './schema'

export const templateNames = {
  welcome: '新用户注册转化',
  reward: '会员满额礼',
  levels: '会员分层营销',
  recall: '沉睡用户召回',
}
export type TemplateName = keyof typeof templateNames
export function template(name: TemplateName) {
  const doc = emptyDocument()
  const add = (
    n: WorkflowNode,
    x: number,
    layer: number,
    from?: string,
    sourcePort: Port = 'next',
  ) => {
    doc.definition.nodes.push(n)
    doc.layout[n.id] = { x, y: layer * 120 }
    if (from) doc.definition.edges.push({ source: from, target: n.id, sourcePort })
  }
  const condition = (id: string, ...rules: Comparison[]): WorkflowNode => ({
    type: 'condition',
    id,
    config: { when: { logic: 'and', rules } },
  })
  const coupon = (id: string, amountFen: number): WorkflowNode => ({
    type: 'coupon',
    id,
    config: { template: '通用满减券', amountFen, limit: 'campaign' },
  })
  const end = (id: string, reason: string): WorkflowNode => ({
    type: 'end',
    id,
    config: { reason },
  })
  const start = (type: NodeType) => add(createNode(type), 0, 0)
  switch (name) {
    case 'welcome':
      start('register')
      add(coupon('coupon', 2000), 0, 1, 'register')
      add(createNode('delay'), 0, 2, 'coupon')
      add(createNode('orders'), 0, 3, 'delay')
      add(
        condition('condition', { field: 'orders.hasPaid', operator: 'eq', value: true }),
        0,
        4,
        'orders',
      )
      add(createNode('points'), -136, 5, 'condition', 'yes')
      add(end('awarded', '已赠送积分'), -136, 6, 'points')
      add(createNode('copy'), 136, 5, 'condition', 'no')
      add({ type: 'sms', id: 'sms', config: { message: '{{copy.text}}' } }, 136, 6, 'copy')
      add(end('reminded', '已发送提醒'), 136, 7, 'sms')
      break
    case 'reward':
      start('paid')
      add(createNode('user'), 0, 1, 'paid')
      add(
        condition(
          'condition',
          { field: 'user.isMember', operator: 'eq', value: true },
          { field: 'paid.paidAmountFen', operator: 'gte', value: 10000 },
        ),
        0,
        2,
        'user',
      )
      add(coupon('coupon', 2000), -136, 3, 'condition', 'yes')
      add(end('issued', '发券完成'), -136, 4, 'coupon')
      add(end('excluded', '未达标'), 136, 3, 'condition', 'no')
      break
    case 'recall':
      start('manual')
      add(createNode('user'), 0, 1, 'manual')
      add(
        condition('dormant', { field: 'user.inactiveDays', operator: 'gt', value: 30 }),
        0,
        2,
        'user',
      )
      add(end('recent', '无需召回'), 160, 3, 'dormant', 'no')
      add(
        { type: 'orders', id: 'orders', config: { period: 'last90days' } },
        -115,
        3,
        'dormant',
        'yes',
      )
      add(
        {
          type: 'classify',
          id: 'classify',
          config: {
            prompt: '根据最近 90 天的 {{orders.count}} 笔订单划分消费频率。',
            categories: ['高频', '一般', '低频'],
          },
        },
        -115,
        4,
        'orders',
      )
      add(
        {
          type: 'copy',
          id: 'copy',
          config: {
            prompt: '为{{classify.category}}消费用户撰写一条回访提醒。',
            maxLength: 70,
          },
        },
        -115,
        5,
        'classify',
      )
      add({ type: 'sms', id: 'sms', config: { message: '{{copy.text}}' } }, -115, 6, 'copy')
      add({ type: 'delay', id: 'delay', config: { duration: 7, unit: 'days' } }, -115, 7, 'sms')
      add(createNode('user', 'after'), -115, 8, 'delay')
      add(
        condition('returned', { field: 'after.inactiveDays', operator: 'lte', value: 7 }),
        -115,
        9,
        'after',
      )
      add(end('back', '召回成功'), -255, 10, 'returned', 'yes')
      add(end('absent', '未召回'), 25, 10, 'returned', 'no')
      break
    case 'levels':
      start('manual')
      add(createNode('user'), 0, 1, 'manual')
      add(condition('high', { field: 'user.level', operator: 'gte', value: 5 }), 0, 2, 'user')
      add(coupon('premium', 10000), -180, 3, 'high', 'yes')
      add(end('premiumEnd', '发放 100 元券'), -180, 4, 'premium')
      add(
        condition('medium', { field: 'user.level', operator: 'gte', value: 3 }),
        180,
        3,
        'high',
        'no',
      )
      add(coupon('standard', 5000), 56, 4, 'medium', 'yes')
      add(end('standardEnd', '发放 50 元券'), 56, 5, 'standard')
      add(coupon('base', 1000), 310, 4, 'medium', 'no')
      add(end('baseEnd', '发放 10 元券'), 310, 5, 'base')
  }
  return workflowDocument.parse(doc)
}
