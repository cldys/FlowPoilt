import { BadRequestException } from '@nestjs/common'
import { isDeepStrictEqual } from 'node:util'
import {
  comparisons,
  configUpdates,
  registry,
  validateGraph,
  workflowDocument,
  type AiInput,
  type ConfigUpdate,
  type Proposal,
  type WorkflowDocument,
  type WorkflowNode,
} from '@flowpilot/contracts'
import { checkTiming, limits, units, periods, operators } from './copilot-graph'
import { turnIntent } from './copilot-intent'
import { affirmativeClauses } from './instruction-evidence'

function checkedPatch(
  input: AiInput,
  after: WorkflowDocument,
  changes: Proposal['changes'],
): Proposal {
  const parsed = workflowDocument.safeParse(after)
  if (!parsed.success)
    throw new BadRequestException('提案中的配置值或类型不符合节点要求，请核对后重试。')
  const problem = validateGraph(parsed.data.definition)[0]
  if (problem) throw new BadRequestException('流程校验未通过。' + problem.message)
  if (!changes.length || isDeepStrictEqual(parsed.data, input.document))
    throw new BadRequestException('当前配置已符合要求，无需修改。')
  return { before: input.document, revision: input.revision, after: parsed.data, changes }
}

const names: Record<string, string> = {
  template: '券模板',
  amountFen: '券面额',
  limit: '限领周期',
  points: '积分',
  message: '短信内容',
  duration: '等待时长',
  unit: '时间单位',
  at: '指定时间',
  period: '查单范围',
  prompt: '提示词',
  maxLength: '字数上限',
  categories: '分类选项',
  reason: '结束原因',
  logic: '组合逻辑',
  operator: '比较符',
  value: '条件值',
  field: '判断字段',
}
const options: Record<string, Record<string, string>> = {
  limit: limits,
  unit: units,
  period: periods,
  operator: operators,
  logic: { and: '并且', or: '或者' },
}
function display(key: string, value: unknown, money: boolean, node: WorkflowNode) {
  if (money) return '¥' + Number(value) / 100
  if (node.type === 'delay' && key === 'duration') return value + ' ' + units[node.config.unit]
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (Array.isArray(value)) return value.join('、')
  const labels = options[key]
  return labels && Object.hasOwn(labels, String(value)) ? labels[String(value)]! : String(value)
}

// A proposal can address an existing config leaf only. Never traverse arbitrary model paths.
function locate(node: WorkflowNode, field: string) {
  if (
    !/^[a-zA-Z]+$/.test(field) &&
    !(
      node.type === 'condition' &&
      /^when(?:\.rules\.\d){0,3}\.(?:logic|operator|field|value)$/.test(field)
    )
  )
    throw new BadRequestException('只允许修改已有节点的配置字段。')
  const path = field.split('.')
  const key = path.pop()!
  let parent: unknown = node.config
  for (const part of path) {
    if (!parent || typeof parent !== 'object' || !Object.hasOwn(parent, part))
      throw new BadRequestException('目标条件不存在，请核对节点和条件。')
    parent = (parent as Record<string, unknown>)[part]
  }
  if (
    !parent ||
    typeof parent !== 'object' ||
    !Object.hasOwn(names, key) ||
    !Object.hasOwn(parent, key)
  )
    throw new BadRequestException('节点没有此配置项，请核对要修改的字段。')
  return { key, container: parent as Record<string, unknown> }
}

// Quantities must be grounded in user input, independent of the model's explanation.
// Omitted currency units are allowed for a single amount in a request about a coupon.
function supportsQuantity(text: string, value: number, money: boolean, key: string) {
  const matches = [...text.matchAll(/\d+(?:\.\d+)?/g)]
  return matches.some((m) => {
    const before = text.slice(0, m.index)
    const after = text.slice(m.index + m[0].length)
    if (/[a-zA-Z_负.-]$/.test(before) || /^(?:%|折)/.test(after)) return false
    if (
      /^(?:元|块|分|积分|小时|天|分钟|秒)?(?:改|调整|调|变|增|降|提高|缩短|换|设)(?:为|成|到|至)/.test(
        after,
      )
    )
      return false
    const number = Number(m[0])
    if (money) {
      if (/^(?:小时|秒|分钟|天|日|周|积分|个积分|次|张|笔|字|人|级)/.test(after)) return false
      const role = before.match(/券|面额|门槛|实付|消费|满|积分|等待/g)?.at(-1)
      if (role && /积分|等待/.test(role)) return false
      if (key === 'value' && role && /券|面额/.test(role)) return false
      if (
        key === 'amountFen' &&
        /(?:满|门槛|实付|消费|达到)[^\d，。]{0,4}$/.test(before) &&
        !/^(?:元|块)?(?:的)?(?:优惠)?券/.test(after)
      )
        return false
      if (key === 'value' && /^(元|块)(的)?(优惠)?券/.test(after)) return false
      if (/^分(?!钟)/.test(after)) return number === value
      return (m[0].split('.')[1]?.length ?? 0) <= 2 && Math.round(number * 100) === value
    }
    if (key === 'points' && /^(元|小时|秒|分钟|天|次|笔)/.test(after)) return false
    if (key === 'duration' && /^(元|积分|笔|张|分(?!钟))/.test(after)) return false
    return number === value
  })
}

// A unit ("天") or the word "时长" alone could also refer to inactivity
// or an order window. Require an actual wait when changing the delay.
const waitSubject = /等待|等候|延[时迟后]|等\d+/
const scope: Record<string, RegExp> = {
  amountFen: /券|面额|代金|优惠金额/,
  points: /积分|赠分|送分|奖励分/,
  limit: /限领|限发|领取|每人|每单|每笔|每天|每日|频次|次数|上限|活动期/,
  duration: waitSubject,
  unit: waitSubject,
  message: /短信|消息|信息|通知|提醒|文案|内容/,
  template: /模板|券名|券种/,
  prompt: /提示|文案|生成|分类|话术|要求/,
  categories: /类别|分类|标签|分组|档位/,
  reason: /结束|原因|终止|结果/,
  maxLength: /长度|字数|字/,
  period: /订单|查单|查询范围/,
  at: /指定时间|时刻|日期|延时|等待/,
  logic: /同时|任一|任何|逻辑|且|或|全部|所有条件|组合/,
  operator:
    /比较|严格|包含|超过|超出|不低于|以上|不超过|以内|至少|最多|[大等小高低]于|[≥><≤=]|满\d/,
  field: /字段|变量|依据|改用|改按|判断条件/,
}
const conditions: Record<string, RegExp> = {
  isMember: /会员|资格/,
  hasPaid: /支付|付款|下单|订单|成交/,
  paidAmountFen: /门槛|实付|支付|消费|满|达标|订单/,
  totalFen: /累计|总额|消费|阈值/,
  inactiveDays: /未登录|沉睡|不活跃|活跃/,
  level: /等级|级别|层级|级/,
  count: /笔|单数|订单数|订单量|次数/,
  category: /类别|分类|标签|分组|档位/,
}
// Match the original condition itself, so a second rule reading the same field
// (for example, the upper bound for a return visit) cannot be changed instead.
function dormantThreshold(peers: WorkflowNode[], update: ConfigUpdate) {
  const thresholds = peers.flatMap((n) =>
    n.type === 'condition'
      ? comparisons(n.config.when).filter(
          (r) =>
            r.field.endsWith('.inactiveDays') && (r.operator === 'gt' || r.operator === 'gte'),
        )
      : [],
  )
  const before = peers.find((n) => n.id === update.nodeId)
  return (
    before &&
    thresholds.length === 1 &&
    locate(before, update.field).container === thresholds[0]
  )
}

function checkScope(
  input: AiInput,
  node: WorkflowNode,
  u: ConfigUpdate,
  key: string,
  money: boolean,
  ref: string,
) {
  const clauses = affirmativeClauses(input.instruction).map((text) => ({
    text,
    identifiers: new Set(text.match(/[a-zA-Z][a-zA-Z0-9_-]*/g)),
  }))
  if (!clauses.length) throw new BadRequestException('本次仅需分析，未接受修改。')
  const peers = input.document.definition.nodes.filter((n) => n.type === node.type)
  const dormant =
    peers.length > 1 &&
    node.type === 'condition' &&
    key === 'value' &&
    dormantThreshold(peers, u)
  const candidates =
    peers.length === 1
      ? clauses
      : clauses.filter(({ text, identifiers }) => {
          if (peers.some((p) => identifiers.has(p.id))) return identifiers.has(node.id)
          return dormant && /沉睡/.test(text) && !waitSubject.test(text)
        })
  if (!candidates.length)
    throw new BadRequestException(
      '有多个「' +
        registry[node.type].label +
        '」节点，请指定其中一个，如 ' +
        peers
          .slice(0, 4)
          .map((n) => n.id)
          .join('、') +
        '。',
    )
  const output = ref.split('.')[1]
  const expected = key === 'value' && output ? conditions[output] : scope[key]
  const matching = candidates.filter(
    ({ text, identifiers }) =>
      identifiers.has(key) ||
      expected?.test(text) ||
      (identifiers.has(node.id) &&
        Object.keys(node.config).length === 1 &&
        node.type !== 'condition'),
  )
  if (!matching.length)
    throw new BadRequestException(
      '提案超出明确的修改范围，请说明要调整的「' + names[key] + '」。',
    )
  const value = u.value
  checkTiming(
    node,
    matching.map((c) => c.text),
    key,
  )
  if (
    typeof value === 'number' &&
    !matching.some((c) => supportsQuantity(c.text, value, money, key))
  )
    throw new BadRequestException(
      money
        ? '提案金额与原文不符，请明确券面额或实付门槛。'
        : '提案数值与原文不符，请明确目标数值。',
    )
}

function comparisonMeta(document: WorkflowDocument, ref: unknown) {
  if (typeof ref !== 'string') return
  const [source, output] = ref.split('.')
  const upstream = document.definition.nodes.find((n) => n.id === source)
  return upstream && output ? registry[upstream.type].outputs[output] : undefined
}

export function configProposal(input: AiInput, updates: unknown): Proposal {
  if (turnIntent(input.instruction, false).mode !== 'edit')
    throw new BadRequestException('本轮没有明确的修改要求，未生成修改提案。')
  const parsed = configUpdates.safeParse(updates)
  if (!parsed.success)
    throw new BadRequestException('修改项格式不完整，请明确节点、字段和新值。')
  const after = structuredClone(input.document)
  const changes: Proposal['changes'] = []
  const seen = new Set<string>()
  // Materialize the whole batch first. A condition may change both its reference and its units.
  const batch = parsed.data.map((u) => {
    const node = after.definition.nodes.find((n) => n.id === u.nodeId)
    if (!node) throw new BadRequestException('找不到提案指定的节点，请重新核对画布。')
    const target = node.id + '.' + u.field
    if (seen.has(target)) throw new BadRequestException('同一字段有重复修改，请明确最终取值。')
    seen.add(target)
    const { key, container } = locate(node, u.field)
    const original = container[key]
    const before = input.document.definition.nodes.find((n) => n.id === u.nodeId)!
    const oldMeta = comparisonMeta(input.document, locate(before, u.field).container.field)
    container[key] = u.value
    return { u, node, key, container, original, oldMeta, before }
  })
  for (const { u, node, key, container, original, oldMeta, before } of batch) {
    const ref = typeof container.field === 'string' ? container.field : ''
    const meta = comparisonMeta(after, ref)
    if (
      key === 'field' &&
      oldMeta?.kind !== meta?.kind &&
      !seen.has(node.id + '.' + u.field.replace(/field$/, 'value'))
    )
      throw new BadRequestException('判断字段单位变化，请同时明确新的条件值。')
    const wasMoney = key === 'amountFen' || (key === 'value' && oldMeta?.kind === 'money')
    const money = key === 'amountFen' || (key === 'value' && meta?.kind === 'money')
    if (isDeepStrictEqual(original, u.value) && wasMoney === money) continue
    checkScope(input, node, u, key, money, ref)
    changes.push({
      nodeId: node.id,
      label: registry[node.type].label + ' · ' + (meta ? meta.label + ' ' : '') + names[key],
      from: display(key, original, wasMoney, before),
      to: display(key, u.value, money, node),
      reason: u.reason,
    })
  }
  return checkedPatch(input, after, changes)
}
