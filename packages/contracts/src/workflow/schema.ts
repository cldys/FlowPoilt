import { z } from 'zod'

const id = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
  .refine((s) => !(s in Object.prototype))
const text = (max = 120) =>
  z
    .string()
    .max(max)
    .refine((s) => s.trim().length > 0 && !s.includes('\0'), '请填写内容')
const positive = z.int().positive().max(999999999)
export const operators = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'] as const
const comparison = z.strictObject({
  field: text(120),
  operator: z.enum(operators),
  value: z.union([z.int().nonnegative(), z.boolean(), text(200)]),
})
export type Comparison = z.infer<typeof comparison>
export type Condition = { logic: 'and' | 'or'; rules: (Comparison | Condition)[] }

function group(depth: number): z.ZodType<Condition> {
  return z.strictObject({
    logic: z.enum(['and', 'or']),
    rules: z
      .array(depth === 1 ? comparison : z.union([comparison, group(depth - 1)]))
      .min(1)
      .max(10),
  })
}
const configs = {
  register: z.strictObject({}),
  paid: z.strictObject({}),
  manual: z.strictObject({}),
  condition: z.strictObject({ when: group(3) }),
  delay: z.strictObject({
    duration: positive,
    unit: z.enum(['seconds', 'minutes', 'hours', 'days']),
  }),
  until: z.strictObject({
    at: z.iso.datetime({ offset: true }).refine((v) => Number.isFinite(Date.parse(v))),
  }),
  user: z.strictObject({}),
  orders: z.strictObject({
    period: z.enum(['sinceRegistration', 'last30days', 'last90days', 'all']),
  }),
  coupon: z.strictObject({
    template: text(),
    amountFen: positive,
    limit: z.enum(['campaign', 'day', 'order']),
  }),
  points: z.strictObject({ points: positive }),
  sms: z.strictObject({ message: text(500) }),
  copy: z.strictObject({ prompt: text(1000), maxLength: positive.max(500) }),
  classify: z.strictObject({
    prompt: text(1000),
    categories: z
      .array(text(30))
      .min(2)
      .max(10)
      .refine((values) => new Set(values.map((v) => v.trim())).size === values.length),
  }),
  end: z.strictObject({ reason: text() }),
}
export type NodeType = keyof typeof configs
export type Port = 'next' | 'yes' | 'no'
export type Output = { label: string; kind: 'string' | 'number' | 'boolean' | 'money' }
type Metadata<K extends NodeType> = {
  label: string
  group: '触发' | '条件' | '时间' | '数据' | '营销动作' | 'AI' | '结束'
  ports: readonly Port[]
  defaults: z.infer<(typeof configs)[K]>
  outputs: Record<string, Output>
}
const next = ['next'] as const
const event = {
  eventId: { label: '事件编号', kind: 'string' },
  userId: { label: '用户编号', kind: 'string' },
} as const
export const registry: { [K in NodeType]: Metadata<K> } = {
  register: { label: '用户注册', group: '触发', ports: next, defaults: {}, outputs: event },
  paid: {
    label: '订单支付成功',
    group: '触发',
    ports: next,
    defaults: {},
    outputs: {
      ...event,
      orderId: { label: '订单编号', kind: 'string' },
      paidAmountFen: { label: '实付金额', kind: 'money' },
    },
  },
  manual: { label: '手动触发', group: '触发', ports: next, defaults: {}, outputs: event },
  condition: {
    label: '条件判断',
    group: '条件',
    ports: ['yes', 'no'],
    defaults: {
      when: { logic: 'and', rules: [{ field: 'orders.hasPaid', operator: 'eq', value: true }] },
    },
    outputs: {},
  },
  delay: {
    label: '延时等待',
    group: '时间',
    ports: next,
    defaults: { duration: 72, unit: 'hours' },
    outputs: {},
  },
  until: {
    label: '等待至指定时间',
    group: '时间',
    ports: next,
    defaults: { at: '2027-01-01T00:00:00.000Z' },
    outputs: {},
  },
  user: {
    label: '查询用户信息',
    group: '数据',
    ports: next,
    defaults: {},
    outputs: {
      isMember: { label: '是否会员', kind: 'boolean' },
      level: { label: '会员等级', kind: 'number' },
      totalFen: { label: '累计消费', kind: 'money' },
      inactiveDays: { label: '未登录天数', kind: 'number' },
      name: { label: '用户姓名', kind: 'string' },
    },
  },
  orders: {
    label: '查询订单信息',
    group: '数据',
    ports: next,
    defaults: { period: 'sinceRegistration' },
    outputs: {
      hasPaid: { label: '是否有支付订单', kind: 'boolean' },
      count: { label: '支付订单数', kind: 'number' },
    },
  },
  coupon: {
    label: '发放优惠券',
    group: '营销动作',
    ports: next,
    defaults: { template: '通用满减券', amountFen: 2000, limit: 'campaign' },
    outputs: { issued: { label: '已发券', kind: 'boolean' } },
  },
  points: {
    label: '赠送积分',
    group: '营销动作',
    ports: next,
    defaults: { points: 100 },
    outputs: {},
  },
  sms: {
    label: '发送短信',
    group: '营销动作',
    ports: next,
    defaults: { message: '您有一张优惠券待使用。' },
    outputs: {},
  },
  copy: {
    label: '文案生成',
    group: 'AI',
    ports: next,
    defaults: { prompt: '提醒新人使用注册时领取的优惠券。', maxLength: 70 },
    outputs: { text: { label: '生成文案', kind: 'string' } },
  },
  classify: {
    label: '智能分类',
    group: 'AI',
    ports: next,
    defaults: { prompt: '判断用户是否需要召回。', categories: ['活跃', '沉睡'] },
    outputs: { category: { label: '分类结果', kind: 'string' } },
  },
  end: {
    label: '流程结束',
    group: '结束',
    ports: [],
    defaults: { reason: '流程完成' },
    outputs: {},
  },
}
export const nodeTypes = Object.keys(registry) as NodeType[]
function node<K extends NodeType>(key: K) {
  return z.strictObject({ id, type: z.literal(key), config: configs[key] })
}
export const workflowNode = z.discriminatedUnion('type', [
  node('register'),
  node('paid'),
  node('manual'),
  node('condition'),
  node('delay'),
  node('until'),
  node('user'),
  node('orders'),
  node('coupon'),
  node('points'),
  node('sms'),
  node('copy'),
  node('classify'),
  node('end'),
])
export type WorkflowNode = z.infer<typeof workflowNode>
export function createNode(type: NodeType, key: string = type): WorkflowNode {
  const config =
    type === 'until'
      ? { at: new Date(Date.now() + 86400000).toISOString() }
      : structuredClone(registry[type].defaults)
  return workflowNode.parse({ id: key, type, config })
}
const edge = z.strictObject({
  source: id,
  sourcePort: z.enum(['next', 'yes', 'no']),
  target: id,
})
export type WorkflowEdge = z.infer<typeof edge>
const coordinate = z.number().min(-1000000).max(1000000)
const point = z.strictObject({ x: coordinate, y: coordinate })
export const workflowDefinition = z
  .strictObject({
    schemaVersion: z.literal(1),
    nodes: z.array(workflowNode).max(100),
    edges: z.array(edge).max(200),
  })
  .superRefine(({ nodes, edges }, ctx) => {
    const ids = new Set(nodes.map((n) => n.id))
    if (ids.size !== nodes.length)
      ctx.addIssue({ code: 'custom', path: ['nodes'], message: '节点标识重复' })
    const outputs = new Map<string, Output>()
    for (const n of nodes)
      for (const [key, output] of Object.entries(registry[n.type].outputs))
        outputs.set(n.id + '.' + key, output)
    function checkTypes(group: Condition, path: (string | number)[]) {
      group.rules.forEach((rule, i) => {
        const at = [...path, 'rules', i]
        if ('logic' in rule) return checkTypes(rule, at)
        const out = outputs.get(rule.field)
        if (!out) return
        const kind = out.kind === 'money' ? 'number' : out.kind
        if (typeof rule.value !== kind)
          ctx.addIssue({
            code: 'custom',
            path: [...at, 'value'],
            message: '门槛类型与变量不匹配',
          })
        if (kind !== 'number' && !['eq', 'ne'].includes(rule.operator))
          ctx.addIssue({
            code: 'custom',
            path: [...at, 'operator'],
            message: '此变量仅支持等于或不等于',
          })
      })
    }
    nodes.forEach((n, i) => {
      if (n.type === 'condition') checkTypes(n.config.when, ['nodes', i, 'config', 'when'])
    })
    const used = new Set<string>()
    edges.forEach(({ source, sourcePort, target }, index) => {
      const key = source + '.' + sourcePort
      if (
        !ids.has(source) ||
        !ids.has(target) ||
        used.has(key) ||
        !registry[nodes.find((n) => n.id === source)!.type].ports.includes(sourcePort)
      )
        ctx.addIssue({
          code: 'custom',
          path: ['edges', index],
          message: '连线引用了未知节点、无效或重复出口',
        })
      used.add(key)
    })
  })
export const workflowDocument = z
  .strictObject({
    definition: workflowDefinition,
    layout: z.record(id, point),
    viewport: point.extend({ zoom: z.number().min(0.1).max(2) }).optional(),
  })
  .superRefine(({ definition: { nodes }, layout }, ctx) => {
    const ids = new Set(nodes.map((n) => n.id))
    if (
      Object.keys(layout).length !== ids.size ||
      nodes.some((n) => !Object.hasOwn(layout, n.id))
    )
      ctx.addIssue({ code: 'custom', path: ['layout'], message: '布局必须与节点对应' })
  })
export type WorkflowDefinition = z.infer<typeof workflowDefinition>
export type WorkflowDocument = z.infer<typeof workflowDocument>
export const emptyDocument = (): WorkflowDocument => ({
  definition: { schemaVersion: 1, nodes: [], edges: [] },
  layout: {},
})
