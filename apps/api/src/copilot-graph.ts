import { BadRequestException } from '@nestjs/common'
import {
  nodeTypes,
  registry,
  workflowDefinition,
  workflowDocument,
  validateGraph,
  type AiInput,
  type Condition,
  type Proposal,
  type WorkflowDefinition,
  type WorkflowDocument,
  type WorkflowNode,
} from '@flowpilot/contracts'
import { affirmativeClauses } from './instruction-evidence'

export const limits = {
  campaign: '活动期间每人一次',
  day: '每天每人一次',
  order: '每笔订单一次',
}
export const units = { seconds: '秒', minutes: '分钟', hours: '小时', days: '天' }
export const periods = {
  sinceRegistration: '自注册以来',
  last30days: '近 30 天',
  last90days: '近 90 天',
  all: '全部订单',
}
export const operators = { eq: '等于', ne: '不等于', gt: '>', gte: '≥', lt: '<', lte: '≤' }
const ports = { next: '下一步', yes: '是', no: '否' }

// Check the final configuration, including unchanged fields that give a number its meaning.
export function checkTiming(node: WorkflowNode, clauses: string[], field?: string) {
  if (node.type === 'delay') {
    const { duration, unit } = node.config
    const text = clauses.join(',')
    const times = [...text.matchAll(/(\d+)(小时|分钟|秒|天)(?!内|以来)/g)]
    if (
      (times.length && !times.some((m) => Number(m[1]) === duration && m[2] === units[unit])) ||
      (field === 'unit' && !text.includes(units[unit]) && !text.includes(unit))
    )
      throw new BadRequestException('等待时长或单位与原文不符，请核对。')
  }
  if (node.type === 'coupon' && (!field || field === 'limit')) {
    const requested = new Set<string>()
    for (const clause of clauses) {
      const period = clause
        .match(/每(?:笔订单|单|笔|天|日)|活动(?:期|内)|整个活动|campaign|order|day/g)
        ?.at(-1)
      if (period)
        requested.add(
          /每天|每日|day/.test(period)
            ? 'day'
            : /每单|每笔|order/.test(period)
              ? 'order'
              : 'campaign',
        )
    }
    if ((requested.size || field === 'limit') && !requested.has(node.config.limit))
      throw new BadRequestException('请核对券的限领周期，明确按活动、每天或每笔订单限领。')
  }
}

export function graphPrompt(): string {
  const library = nodeTypes.map((type) => {
    const meta = registry[type]
    const outputs = Object.entries(meta.outputs).map(([key, value]) => key + ':' + value.kind)
    return [type, meta.label, JSON.stringify(meta.defaults), outputs.join(',')].join(' ')
  })
  return [
    '只生成草稿预览，不执行活动。新建图包含 nodes 和 edges，不传布局。节点 {id,type,config}，id 用唯一英文标识，连线 {source,sourcePort,target} 填节点 id。',
    '仅一个触发器 register/paid/manual。condition 必须有 yes 和 no 两条出边，end 无出边，其他节点恰有一条 next。每条路径到独立 end，不能汇聚、成环或悬空。',
    '只用上游输出，条件 field 为 id.字段，logic 为 and 或 or，value 类型对应字段，布尔和文本只用 eq/ne。文案变量写 {{id.字段}}。金额字段均为整数分（原文 5 元写 500），积分为整数。不得自行增加权益或触达，关键金额或单位缺失先追问。',
    'operator、unit、period、limit 枚举分别为 ' +
      JSON.stringify([operators, units, periods, limits]),
    '下表为类型、名称、config 格式示例、输出字段及类型。示例数值不可替代用户要求。',
    ...library,
  ].join('\n')
}

function describeCondition(
  group: Condition,
  graph: WorkflowDefinition,
  thresholds: Set<number>,
): string {
  return group.rules
    .map((rule) => {
      if ('logic' in rule) return '（' + describeCondition(rule, graph, thresholds) + '）'
      const [id, key] = rule.field.split('.')
      const source = graph.nodes.find((node) => node.id === id)!
      const field = registry[source.type].outputs[key!]!
      if (field.kind === 'money' && !thresholds.has(Number(rule.value)))
        throw new BadRequestException('无法从原文核对金额门槛，请明确门槛和单位。')
      const value =
        field.kind === 'money'
          ? Number(rule.value) / 100 + ' 元'
          : typeof rule.value === 'boolean'
            ? rule.value
              ? '是'
              : '否'
            : rule.value
      return id + ' 的' + field.label + ' ' + operators[rule.operator] + ' ' + value
    })
    .join(group.logic === 'and' ? ' 且 ' : ' 或 ')
}

function description(
  node: WorkflowNode,
  graph: WorkflowDefinition,
  thresholds: Set<number>,
): string {
  switch (node.type) {
    case 'condition':
      return describeCondition(node.config.when, graph, thresholds)
    case 'coupon':
      return [
        node.config.template,
        node.config.amountFen / 100 + ' 元',
        limits[node.config.limit],
      ].join(' · ')
    case 'points':
      return node.config.points + ' 积分'
    case 'delay':
      return node.config.duration + ' ' + units[node.config.unit]
    case 'until':
      return node.config.at
    case 'orders':
      return periods[node.config.period]
    case 'end':
      return node.config.reason
    case 'sms':
      return node.config.message
    case 'copy':
      return node.config.prompt + ' · 最多 ' + node.config.maxLength + ' 字'
    case 'classify':
      return node.config.prompt + ' · ' + node.config.categories.join(' / ')
    default:
      return ''
  }
}

function creationEvidence(instruction: string, trigger: WorkflowNode) {
  const clauses = affirmativeClauses(instruction)
  const text = clauses.join(',').normalize('NFKC')
  // A later payment check in a registration flow does not authorize a payment trigger.
  const event = text.match(
    /(?<register>注册|register)|(?<manual>手动|人工启动|manual)|(?<paid>支付|实付|付款|每单|paid)/i,
  )
  if (!event?.groups?.[trigger.type])
    throw new BadRequestException(
      '请明确要创建流程及其触发方式（用户注册、订单支付成功或手动触发）。',
    )
  // Asking for copy, or for a notification through another channel, is not a request to send SMS.
  const sms = clauses.filter((clause) =>
    /(?:(?<!触)发|推送|收到).{0,18}(?:短信|sms)(?!文案|模板)|(?:短信|sms)(?:并?发送|通知|提醒|触达)/i.test(
      clause,
    ),
  ).length
  // Separate amounts by role, so a wait time or a spend threshold cannot fund a reward.
  const thresholds = new Set<number>()
  const rewards = { coupon: [] as number[], points: [] as number[], sms }
  for (const match of text.matchAll(/\d+(?:\.\d+)?/g)) {
    const before = text.slice(0, match.index)
    const after = text.slice(match.index + match[0].length)
    if (/[-.负]$/.test(before)) continue
    const value = Number(match[0])
    if (/^(元|块)/.test(after) || /¥$/.test(before)) {
      if (/\.\d{3}/.test(match[0])) continue
      const fen = Math.round(value * 100)
      const threshold = /(?:满|实付|消费|门槛|支付|达到)[^\d,。送赠发领得奖返券]{0,6}$/.test(
        before,
      )
      if (
        !threshold &&
        (/^(元|块)?[^\d,。送赠发领得奖返]{0,5}券/.test(after) ||
          /券[^\d,。]{0,6}$/.test(before) ||
          (text.includes('券') && /[送赠发领得奖返][^\d,。]{0,4}$/.test(before)))
      )
        rewards.coupon.push(fen)
      else thresholds.add(fen)
    } else if (
      /^(?:点|个)?积分|^分(?!钟)/.test(after) ||
      (/积分(?:为|数量|共)?$/.test(before) && !/^(天|小时|分钟)/.test(after))
    ) {
      rewards.points.push(value)
    }
  }
  return { rewards, thresholds, clauses }
}

export function createGraphProposal(input: AiInput, definition: unknown): Proposal {
  if (input.document.definition.nodes.length)
    throw new BadRequestException('仅可在空白画布生成新流程。')
  const result = workflowDefinition.safeParse({ schemaVersion: 1, ...(definition as object) })
  if (!result.success)
    throw new BadRequestException('流程结构或节点配置格式错误，请检查节点、变量和连线。')
  const graph = result.data
  const [issue] = validateGraph(graph)
  if (issue) throw new BadRequestException(issue.message)
  const trigger = graph.nodes.find((node) => registry[node.type].group === '触发')!
  const { rewards, thresholds, clauses } = creationEvidence(input.instruction, trigger)

  // A valid definition is a tree. Each leaf gets one lane, with parents centred over children.
  const layout: WorkflowDocument['layout'] = {}
  const changes: Proposal['changes'] = []
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]))
  let lane = 0
  function visit(node: WorkflowNode, depth: number, remaining: typeof rewards): number {
    const { id, type } = node
    checkTiming(node, clauses)
    // Siblings are mutually exclusive, but sequential grants need separate evidence.
    if (type === 'sms') {
      if (!remaining.sms) throw new BadRequestException('请明确是否要发送短信及发送次数。')
      remaining = { ...remaining, sms: remaining.sms - 1 }
    } else if (type === 'coupon' || type === 'points') {
      const value = type === 'coupon' ? node.config.amountFen : node.config.points
      const index = remaining[type].indexOf(value)
      if (index < 0)
        throw new BadRequestException(
          '请在原文中明确每次发放的' + (type === 'coupon' ? '券面额（元）' : '积分数量') + '。',
        )
      const unused = remaining[type].slice()
      unused.splice(index, 1)
      remaining = { ...remaining, [type]: unused }
    }
    const { label, ports: exits } = registry[type]
    const children = exits.map((port) => {
      const edge = graph.edges.find((edge) => edge.source === id && edge.sourcePort === port)!
      return { port, child: nodes.get(edge.target)! }
    })
    const links = children.map(({ port, child }) => ports[port] + ' → ' + child.id)
    changes.push({
      nodeId: id,
      label: label + ' · ' + id,
      from: '—',
      to: [description(node, graph, thresholds), ...links].filter(Boolean).join(' · '),
    })
    const positions = children.map(({ child }) => visit(child, depth + 1, remaining))
    const x = positions.length ? (positions[0]! + positions.at(-1)!) / 2 : lane++ * 270
    layout[id] = { x, y: depth * 136 }
    return x
  }
  visit(trigger, 0, rewards)
  const after = workflowDocument.parse({ ...input.document, definition: graph, layout })
  return { revision: input.revision, before: input.document, after, changes }
}
