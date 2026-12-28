import {
  demoOrder,
  interpolate,
  matches,
  registry,
  type Comparison,
  type Condition,
  type WorkflowDefinition,
  type WorkflowNode,
} from '@flowpilot/contracts'

export type FlowRisk = {
  level: 'risk' | 'suggestion'
  nodeId: string
  title: string
  impact: string
  advice: string
  relatedId?: string
}

type Finding = Omit<FlowRisk, 'nodeId'>
type Report = (finding: Finding) => void
type Step = { node: WorkflowNode; at: number; required?: Comparison[] }

function yuan(fen: number) {
  const digits = String(fen).padStart(3, '0')
  const fraction = digits.slice(-2).replace(/0+$/, '')
  return digits.slice(0, -2) + (fraction ? '.' + fraction : '')
}

function amountLimit(field: string) {
  return field.endsWith('.paidAmountFen')
    ? demoOrder.shape.paidAmountFen.maxValue!
    : Number.MAX_SAFE_INTEGER
}

// Thresholds are integers. Inactive days can be fractional, so sample
// between adjacent thresholds as well as on each boundary.
function numericResult(rules: Comparison[]) {
  const field = rules[0]!.field
  const limit = amountLimit(field)
  const step = field.endsWith('.inactiveDays') ? 0.5 : 1
  const candidates = [0, ...rules.flatMap((r) => [Number(r.value), Number(r.value) + step])]
  const outcomes = candidates
    .filter((c) => c <= limit)
    .map((c) => matches({ logic: 'and', rules }, { [field]: c }))
  return outcomes.every((v) => v === outcomes[0]) ? outcomes[0] : undefined
}

function amountBoundary(label: string, rule: Comparison, result: boolean | undefined): Finding {
  const value = Number(rule.value)
  const op = rule.operator
  const limit = amountLimit(rule.field)
  if (result !== undefined) {
    return {
      level: 'risk',
      title: result ? '金额条件始终成立' : '金额条件无法满足',
      impact:
        label +
        '范围为 0 至 ' +
        yuan(limit) +
        ' 元，当前 ' +
        yuan(value) +
        ' 元门槛下，该项始终' +
        (result ? '成立' : '不成立') +
        '。',
      advice:
        '核对金额单位、比较方式和上下限，将门槛调整到可达范围内，再验证达标和未达标两种情况。',
    }
  }
  const includes = op === 'gte' || op === 'lte' || op === 'eq'
  const samples = [value - 1, value, value + 1]
    .filter((n) => n >= 0 && n <= limit)
    .map(yuan)
    .join('、')
  const change = {
    gt: '若规则为「满额」，请改用大于等于（≥）。',
    lt: '若包含上限，请改用小于等于（≤）。',
    eq: '仅匹配这一金额。若为满额活动，请核对是否应使用 ≥。',
    ne: '其余金额均满足该项。请核对是否只排除此值。',
    gte: value === limit ? '仅上限金额达标。' : '若需超过门槛，请改用 >。',
    lte: value === 0 ? '仅零元达标。' : '若需低于上限，请改用 <。',
  }
  return {
    level: op === 'gte' || op === 'lte' ? 'suggestion' : 'risk',
    title: '金额边界',
    impact:
      label + '恰好 ' + yuan(value) + ' 元时，' + (includes ? '满足' : '不满足') + '该项条件。',
    advice:
      change[op] +
      (rule.field.endsWith('.totalFen')
        ? '核对多笔订单累计至 ' + samples + ' 元时的判断结果。'
        : '用 ' + samples + ' 元分别仿真。'),
  }
}

function limitRisk(limit: 'day' | 'order', paid: boolean): Finding {
  return {
    level: 'risk',
    title: limit === 'day' ? '跨日限领' : '按单限领',
    impact:
      limit === 'day'
        ? '按触发事件的北京时间日期限领。同一用户跨日达标可能再次领取。'
        : paid
          ? '同一用户用不同订单达标，可能多次领券。'
          : '流程由非支付事件触发，系统按事件编号限领。换一个事件仍可再领。',
    advice:
      '若同一模板每人仅能领一次，请改为「活动期间每人一次」。' +
      (limit === 'day'
        ? '让同一用户在相邻两天分别达标，核对第二次是否被拦截。'
        : paid
          ? '用同一用户的两笔不同订单复测。'
          : '用同一用户的两个不同事件复测。'),
  }
}

function actionRisks(node: WorkflowNode, path: Step[], at: number, report: Report) {
  if (node.type === 'coupon') {
    if (node.config.limit !== 'campaign')
      report(limitRisk(node.config.limit, path[0]?.node.type === 'paid'))
    const same = path
      .map((s) => s.node)
      .filter((n) => n.type === 'coupon' && n.config.template === node.config.template)
    if (same.length) {
      // The ledger keys on the trigger, user, template and limit, not the face value or wake time.
      const prior = same.find(
        (n) => n.type === 'coupon' && n.config.limit === node.config.limit,
      )
      report({
        level: 'risk',
        relatedId: (prior ?? same[0]!).id,
        title: '同一模板多次发券',
        impact: prior
          ? '「' +
            node.config.template +
            '」沿途限领周期相同，前一张发放成功后本次会被拦截，修改面额也无法单独领取。'
          : '「' +
            node.config.template +
            '」使用不同限领周期，分别计数，库存充足时同一用户可能重复领取。',
        advice:
          '若仅发一次，请保留一个发券节点。若两张券用途不同，请核对模板并逐笔验证发券流水。',
      })
    }
  }
  if (node.type !== 'points' && node.type !== 'sms') return
  const parent = path.at(-1)?.node
  if (parent?.type === 'coupon') {
    report({
      level: 'risk',
      relatedId: parent.id,
      title: '未区分发券结果',
      impact:
        '即使库存不足或已领过，仍会执行' +
        (node.type === 'sms'
          ? '短信通知，可能误报到账。'
          : '积分发放，可能多送 ' + node.config.points + ' 积分。'),
      advice: '若仅奖励领券成功的用户，请在发券后判断「已发券」，将成功分支接到此节点。',
    })
  }
  if (node.type === 'points') {
    const earlier = path.map((s) => s.node).filter((n) => n.type === 'points')
    if (!earlier.length) return
    const total = earlier.reduce((sum, n) => sum + n.config.points, node.config.points)
    report({
      level: 'risk',
      relatedId: earlier.at(-1)!.id,
      title: '同一路径多次赠分',
      impact: '执行到这里会累计赠送 ' + total + ' 积分，各节点独立入账。',
      advice: '核对单次活动应赠总额。如有重复，请删除多余节点并重新连接下游，再核对积分流水。',
    })
  } else {
    const earlier = path.filter((s) => s.node.type === 'sms')
    const last = earlier.at(-1)
    if (!last) return
    const immediate = last.at === at
    report({
      level: immediate ? 'risk' : 'suggestion',
      relatedId: last.node.id,
      title: immediate ? '连续发送短信' : '多次触达同一用户',
      impact:
        '执行到这里会向同一用户发送 ' +
        (earlier.length + 1) +
        ' 条模拟短信。' +
        (immediate ? '最近两条之间没有有效等待。' : ''),
      advice: '内容相近时请合并通知。分次提醒时请核对间隔，并在发送前重新确认是否仍需提醒。',
    })
  }
}

function wakeTime(node: WorkflowNode, at: number, report: Report) {
  if (node.type === 'delay') {
    const ms = { seconds: 1000, minutes: 60000, hours: 3600000, days: 86400000 }
    const wake = at + node.config.duration * ms[node.config.unit]
    if (Number.isFinite(new Date(wake).getTime())) return wake
    report({
      level: 'risk',
      title: '等待时间过长',
      impact: '按当前时间起算，唤醒时间超出可执行范围，后续动作无法执行。',
      advice: '检查延时的数值和单位，缩短时长后用仿真时钟推进到唤醒点复测。',
    })
    return undefined
  }
  if (node.type === 'until') {
    const wake = Date.parse(node.config.at)
    if (wake > at) return wake
    report({
      level: 'risk',
      title: '到达时已过等待时间',
      impact:
        '若现在触发，到达此节点时已到或超过北京时间 ' +
        new Date(wake).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) +
        '，流程不会等待。',
      advice: '检查北京时间与上游延时。若希望每次触发后间隔固定时长，请改用延时等待。',
    })
  }
  return at
}

// Only combine immediate siblings. Flattening nested groups would incorrectly
// turn alternatives into independent requirements.
function conditionRisks(group: Condition, report: Report) {
  const rules = group.rules.filter((r): r is Comparison => !('logic' in r))
  const amounts = rules.filter(
    (r) => r.field.endsWith('.paidAmountFen') || r.field.endsWith('.totalFen'),
  )
  if (group.logic === 'or') {
    const membership = rules.some(
      (r) =>
        r.field.endsWith('.isMember') &&
        ((r.operator === 'eq' && r.value === true) ||
          (r.operator === 'ne' && r.value === false)),
    )
    if (membership && amounts.some((rule) => numericResult([rule]) !== false))
      report({
        level: 'risk',
        title: '会员与金额任选其一',
        impact: '只要金额符合条件，非会员也能满足这一组。会员则无需满足金额门槛。',
        advice:
          '若两项缺一不可，请将本组改为「全部满足」，分别用非会员达标和会员未达标的订单复测。',
      })
    return false
  }
  let impossible = false
  for (const field of new Set(amounts.map((r) => r.field))) {
    const same = amounts.filter((r) => r.field === field)
    if (same.length < 2 || numericResult(same) !== false) continue
    impossible = true
    report({
      level: 'risk',
      title: '金额条件无交集',
      relatedId: field.split('.')[0],
      impact: '金额以分为最小单位，该组金额条件无法同时满足。',
      advice: '核对同一金额的上下限和等号，确保至少有一个可达金额，再用区间内外的订单复测。',
    })
  }
  return impossible
}

function references(node: WorkflowNode, path: Step[], at: number, report: Report) {
  const seen = new Set<string>()
  if (node.type === 'orders' && path[0]?.node.type === 'register') {
    const days = { last30days: 30, last90days: 90, sinceRegistration: Infinity, all: Infinity }[
      node.config.period
    ]
    if (at - path[0].at > days * 86400000)
      report({
        level: 'risk',
        title: '查询窗口短于注册后的等待时间',
        impact: '仅查询最近 ' + days + ' 天，注册初期的支付可能不计入订单数。',
        advice: '若需覆盖整个注册转化期，请改为「自注册以来」，并用刚注册就支付的用户复测。',
      })
  }
  function read(field: string, rule?: Comparison): boolean | undefined {
    const [id, key] = field.split('.') as [string, string]
    const source = path.find((s) => s.node.id === id)!
    const output = registry[source.node.type].outputs[key]!
    let result: boolean | undefined
    if (rule && output.kind === 'money') {
      result = numericResult([rule])
      const comparison = field + ':' + rule.operator + ':' + rule.value
      if (!seen.has(comparison)) {
        seen.add(comparison)
        report({ ...amountBoundary(output.label, rule, result), relatedId: id })
      }
    }
    if (
      rule &&
      source.node.type === 'classify' &&
      !source.node.config.categories.includes(String(rule.value))
    ) {
      result = rule.operator === 'ne'
      report({
        level: 'risk',
        relatedId: id,
        title: '分类条件未匹配候选值',
        impact:
          '分类不可能输出「' +
          rule.value +
          '」，该项条件始终' +
          (rule.operator === 'eq' ? '不成立' : '成立') +
          '。',
        advice:
          '请将判断值改为候选之一（' +
          source.node.config.categories.join('、') +
          '），或核对上游分类选项。',
      })
    }
    if (
      source.at < at &&
      !seen.has(id) &&
      (source.node.type === 'orders' || source.node.type === 'user')
    ) {
      seen.add(id)
      report({
        level: 'risk',
        relatedId: id,
        title: '等待后仍用旧查询结果',
        impact: '「' + output.label + '」取自等待前，期间的变化不会反映到此处。',
        advice:
          '若需最新状态，请在等待后重新查询并改用新节点的变量。' +
          (key === 'inactiveDays'
            ? '在等待期间插入登录事件复测。'
            : source.node.type === 'orders' || key === 'totalFen'
              ? '在等待期间插入支付事件复测。'
              : ''),
      })
    }
    return result
  }
  function inspect(group: Condition): boolean | undefined {
    const conflict = conditionRisks(group, report)
    const terms = group.rules.map((rule) =>
      'logic' in rule ? inspect(rule) : read(rule.field, rule),
    )
    if (conflict) return false
    // One true term fixes OR, one false term fixes AND. Otherwise an
    // unknown sibling means both branches must still be checked.
    const decisive = group.logic === 'or'
    if (terms.includes(decisive)) return decisive
    return terms.includes(undefined) ? undefined : !decisive
  }
  if (node.type === 'condition') return inspect(node.config.when)
  const text =
    node.type === 'sms'
      ? node.config.message
      : node.type === 'copy' || node.type === 'classify'
        ? node.config.prompt
        : ''
  interpolate(text, (field) => {
    read(field)
    return ''
  })
  return undefined
}

// A true AND or false OR constrains every direct term. A choice between
// alternatives does not tell us which term matched.
function requiredTerms(group: Condition, yes: boolean) {
  if (group.rules.length > 1 && (group.logic === 'and') !== yes) return []
  const invert = { eq: 'ne', ne: 'eq', gt: 'lte', gte: 'lt', lt: 'gte', lte: 'gt' } as const
  const terms = group.rules.filter((rule): rule is Comparison => !('logic' in rule))
  return yes ? terms : terms.map((rule) => ({ ...rule, operator: invert[rule.operator] }))
}

function compatible(rules: Comparison[]) {
  const { field, value } = rules[0]!
  if (typeof value === 'number') return numericResult(rules) !== false
  // Text has no ordering. Without an equality constraint there can be other values.
  const equal = rules.find((r) => r.operator === 'eq')
  if (typeof value === 'string' && !equal) return true
  const candidates = equal ? [equal.value] : [true, false]
  return candidates.some((v) => matches({ logic: 'and', rules }, { [field]: v }))
}

function upstreamConflict(path: Step[], terms: Comparison[]) {
  for (const field of new Set(terms.map((r) => r.field))) {
    const current = terms.filter((r) => r.field === field)
    if (!compatible(current)) continue
    const known: Comparison[] = []
    let last: string | undefined
    for (const step of path) {
      const earlier = step.required?.filter((r) => r.field === field)
      if (!earlier?.length) continue
      if (!compatible([...earlier, ...current])) return step.node.id
      known.push(...earlier)
      last = step.node.id
    }
    if (last && !compatible([...known, ...current])) return last
  }
}

// A validated graph is a rooted tree. Keep ancestor state local to each branch.
export function flowRisks(graph: WorkflowDefinition, now = Date.now()): FlowRisk[] {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]))
  const findings: FlowRisk[] = []
  function visit(node: WorkflowNode, path: Step[], at: number) {
    const report: Report = (finding) => findings.push({ nodeId: node.id, ...finding })
    const matched = references(node, path, at, report)
    actionRisks(node, path, at, report)
    const next = wakeTime(node, at, report)
    if (next === undefined) return
    for (const edge of graph.edges) {
      if (edge.source !== node.id) continue
      if (matched !== undefined && edge.sourcePort !== (matched ? 'yes' : 'no')) continue
      const step: Step = { node, at }
      if (node.type === 'condition') {
        const yes = edge.sourcePort === 'yes'
        step.required = requiredTerms(node.config.when, yes)
        const relatedId = upstreamConflict(path, step.required)
        if (relatedId) {
          report({
            level: 'risk',
            title: '与上游条件冲突',
            relatedId,
            impact:
              '按上游已满足的条件，本节点的「' +
              (yes ? '是' : '否') +
              '」出口无法到达，下游动作不会执行。',
            advice:
              '对照两处判断使用的变量和比较方式，调整冲突条件或移除多余分支，再分别验证两个出口。',
          })
          continue
        }
      }
      visit(nodes.get(edge.target)!, [...path, step], next)
    }
  }
  const start = graph.nodes.find((n) => registry[n.type].group === '触发')
  if (start) visit(start, [], now)
  return findings
}
