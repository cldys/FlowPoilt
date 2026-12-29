import {
  comparisons,
  workflowAngles,
  type Condition,
  type RehearsalScene,
  type WorkflowDefinition,
  type WorkflowNode,
  type WorkflowSceneRequest,
} from '@flowpilot/contracts'

function seconds(n: WorkflowNode) {
  if (n.type !== 'delay') return []
  return [
    n.config.duration * { seconds: 1, minutes: 60, hours: 3600, days: 86400 }[n.config.unit],
  ]
}

export const sampleStart = '2026-12-01T08:00:00+08:00'

type Boundary = { field: string; values: number[]; unit: string }

// Goals describe independent input dimensions, never a scene or its answer. Each
// batch takes a fresh slice. Only graph-derived labels and numbers go upstream.
function focusPlan(
  { nodes, edges }: WorkflowDefinition,
  angles: string[],
  boundaries: Boundary[],
  ids: Map<string, string>,
  priority: string[],
  riskNodes: string[],
) {
  const waiting = new Set(
    nodes.filter((n) => n.type === 'delay' || n.type === 'until').map((n) => n.id),
  )
  for (const target of waiting) {
    for (const edge of edges) if (edge.target === target) waiting.add(edge.source)
  }
  // Keep the example clock consistent across month boundaries. An absolute
  // wait has its own clock and must not be constrained by this example.
  const absolute = nodes.some((n) => n.type === 'until')
  function loginHint(elapsed: number) {
    if (absolute || !Number.isFinite(elapsed) || elapsed > 36500 * 86400) return ''
    const wall = new Date(Date.parse(sampleStart) + (28800 - elapsed) * 1000)
    return '（按示例起点，lastLogin=' + wall.toISOString().slice(0, 19) + '+08:00）'
  }
  const beforeWait = new Set([...waiting].map((id) => ids.get(id)))
  const pending = new Map<string, string[]>()
  const suggest = (hint: string, ...tags: string[]) => pending.set(hint, tags)
  // Take one relevant goal per flagged limit before expanding threshold variants.
  // Use only the current configuration, never the original finding's prose.
  for (const node of nodes) {
    if (node.type !== 'coupon' || !riskNodes.includes(node.id)) continue
    if (node.config.limit === 'day')
      suggest('同人跨北京时间零点两次触发，均满足条件', '重复领取')
    if (node.config.limit === 'order')
      suggest(
        nodes.some((n) => n.type === 'paid')
          ? '同人两笔不同订单，均满足条件'
          : '同人两次不同事件触发，均满足条件',
        '重复领取',
      )
  }
  const initial = boundaries.filter(
    (b) =>
      !b.field.endsWith('.inactiveDays') ||
      !waiting.size ||
      beforeWait.has(b.field.split('.')[0]),
  )
  for (const b of initial) {
    const angle = b.field.endsWith('Fen')
      ? '金额边界'
      : b.field.endsWith('.level')
        ? '等级边界'
        : b.field.endsWith('.inactiveDays')
          ? '未登录天数'
          : '条件分支'
    for (const value of b.values)
      suggest(
        b.field +
          ' 取 ' +
          value +
          ' ' +
          b.unit +
          (b.unit === '秒' ? loginHint(value) : '') +
          '，其他条件满足',
        angle,
      )
  }
  let entry: string | undefined
  const variants: { hint: string; tags: string[] }[] = []
  if (angles.includes('回访状态') || angles.includes('支付时点')) {
    entry = '检查等待时，先满足进入等待的全部条件，起点即首次触发。'
    for (const n of nodes) {
      if (n.type !== 'condition' || !waiting.has(n.id)) continue
      const branches = edges.filter((e) => e.source === n.id && waiting.has(e.target))
      if (branches.length !== 1 || branches[0]?.sourcePort !== 'yes') continue
      for (const r of comparisons(n.config.when)) {
        if (
          r.field.endsWith('.inactiveDays') &&
          r.operator === 'gt' &&
          entry.length < 220 &&
          typeof r.value === 'number'
        ) {
          entry +=
            '要进入 ' +
            ids.get(n.id) +
            ' 的 yes 分支，lastLogin 建议早于起点 ' +
            (r.value + 1) +
            ' 天' +
            loginHint((r.value + 1) * 86400) +
            '。'
        }
      }
    }
    for (const n of nodes) {
      if (n.type !== 'delay' && n.type !== 'until') continue
      const [wait] = seconds(n)
      for (const [angle, event, none] of [
        ['回访状态', 'user.login', '始终未回访'],
        ['支付时点', 'order.paid', '始终未支付'],
      ] as const) {
        if (!angles.includes(angle)) continue
        const target = '进入 ' + ids.get(n.id) + ' 等待，'
        for (const d of [0, -1, 1]) {
          const at = d === 0 ? '到期同刻' : d < 0 ? '到期前一秒' : '到期后一秒'
          variants.push({
            hint:
              target + at + (wait ? '（等待起点+' + (wait + d) + '秒）' : '') + '追加 ' + event,
            tags: [angle, '时间边界'],
          })
        }
        variants.push({ hint: target + none, tags: [angle, '正常路径'] })
      }
    }
    for (const { hint, tags } of variants) suggest(hint, ...tags)
  }
  if (angles.includes('参与资格')) suggest('仅会员条件不满足，其他条件均满足', '参与资格')
  if (angles.includes('动作顺序')) suggest('跟踪同人一次触发的全部动作顺序', '动作顺序')
  const actors = ['同人两次触发，间隔很短', '两人依次触发', '两人同刻依次触发']
  if (angles.includes('重复领取')) {
    actors.splice(1, 0, '同人跨北京时间零点两次触发')
    suggest('符合发券条件但库存为零，检查后续动作', '库存不足')
    suggest('两人依次触发争最后一张券', '库存不足')
  }
  if (variants.length)
    actors.push('两人错峰触发，按第二人计时', '同人首次等待结束后再次触发，按后次计时')
  else {
    variants.push({ hint: '均满足条件', tags: ['正常路径'] })
    if (angles.includes('条件分支'))
      for (const hint of ['仅首次符合条件', '仅后一次符合条件'])
        variants.push({ hint, tags: ['条件分支'] })
  }
  if (angles.includes('库存不足'))
    for (const hint of ['均符合条件，库存仅一张', '符合条件但无库存'])
      variants.push({ hint, tags: ['库存不足'] })
  for (const { hint, tags } of variants)
    for (const actor of actors)
      suggest(actor + '，' + hint, ...tags, ...(actor.startsWith('同人') ? ['重复领取'] : []))
  return (count: number, missing: string[]) => {
    const goals: string[] = []
    for (const wanted of [priority, missing, undefined]) {
      for (const [hint, tags] of pending) {
        if (goals.length === count) return { entry, goals }
        if (wanted && !tags.some((tag) => wanted.includes(tag))) continue
        goals.push(hint)
        pending.delete(hint)
      }
    }
    return { entry, goals }
  }
}

// Model-facing data is derived only from allowed graph fields. Use the same opaque
// reference for a string literal and a category that it compares against.
export function planFor(definition: WorkflowDefinition, request: WorkflowSceneRequest) {
  const { nodes, edges } = definition
  const ids = new Map(nodes.map((n, i) => [n.id, 'N' + (i + 1)]))
  const targets = new Map(nodes.map((n) => [ids.get(n.id)!, n]))
  const literals = new Map<string, string>()
  function alias(value: string) {
    if (!literals.has(value)) literals.set(value, 'V' + (literals.size + 1))
    return literals.get(value)!
  }
  const boundaries: Boundary[] = []
  function condition(group: Condition): Condition {
    return {
      logic: group.logic,
      rules: group.rules.map((rule) => {
        if ('logic' in rule) return condition(rule)
        const [id, property] = rule.field.split('.')
        const field = ids.get(id!) + '.' + property
        if (typeof rule.value === 'number') {
          const scale = property === 'inactiveDays' ? 86400 : 1
          const n = rule.value * scale
          const unit = scale > 1 ? '秒' : property?.endsWith('Fen') ? '分' : '整数'
          boundaries.push({ field, unit, values: [n, n - 1, n + 1].filter((x) => x >= 0) })
        }
        return {
          field,
          operator: rule.operator,
          value: typeof rule.value === 'string' ? alias(rule.value) : rule.value,
        }
      }),
    }
  }
  function config(node: WorkflowNode) {
    switch (node.type) {
      case 'condition':
        return { when: condition(node.config.when) }
      case 'coupon':
        return {
          template: alias(node.config.template),
          amountFen: node.config.amountFen,
          limit: node.config.limit,
        }
      case 'classify':
        return { categories: node.config.categories.map(alias) }
      case 'orders':
      case 'delay':
      case 'points':
      case 'until':
        return node.config
      default:
        return {}
    }
  }
  const angles = workflowAngles(definition)
  const priority = angles.filter((a) => request.priorityAngles?.includes(a))
  const data = {
    nodes: nodes.map((n) => ({ id: ids.get(n.id), type: n.type, config: config(n) })),
    edges: edges.map((e) => ({
      source: ids.get(e.source),
      sourcePort: e.sourcePort,
      target: ids.get(e.target),
    })),
    priorityNodes: nodes
      .filter((n) => request.priorityNodeIds?.includes(n.id))
      .map((n) => ids.get(n.id)),
    priority,
    angles,
    boundaries,
    waits: nodes.flatMap(seconds).map((n) => ({
      unit: '秒',
      at: [n - 1, n, n + 1],
      goal: '复查或到期前一秒、同刻、后一秒、始终未改变',
    })),
  }
  return {
    data,
    targets,
    nextFocus: focusPlan(
      definition,
      angles,
      boundaries,
      ids,
      priority,
      request.mode === 'new' ? (request.priorityNodeIds ?? []) : [],
    ),
  }
}

// Compare inputs by their effect on this workflow. A different day matters at
// midnight, relative times matter around waits, absolute time matters for until.
export function scenarioIdentity({ nodes }: WorkflowDefinition) {
  const rules = nodes.flatMap((n) => (n.type === 'condition' ? comparisons(n.config.when) : []))
  const reads = (field: string) => rules.some((r) => r.field.endsWith('.' + field))
  const has = (type: string) => nodes.some((n) => n.type === type)
  const bounds = (field: string, scale = 1) =>
    rules.flatMap((r) =>
      r.field.endsWith('.' + field) && typeof r.value === 'number' ? [r.value * scale] : [],
    )
  const amount = bounds('paidAmountFen')
  const levels = bounds('level')
  const elapsed = bounds('inactiveDays', 86400)
  const windows = nodes.flatMap((n) =>
    n.type === 'orders'
      ? n.config.period === 'last30days'
        ? [30 * 86400]
        : n.config.period === 'last90days'
          ? [90 * 86400]
          : []
      : [],
  )
  const waits = nodes.flatMap(seconds)
  const elapsedBounds = elapsed.flatMap((n) => [n, ...waits.map((w) => n - w)])
  const absolute = has('until')
  const stock = has('coupon')
  const total = reads('totalFen')
  const useHistory = has('orders') || has('classify') || total
  const day = (at: number) => Math.floor((at + 28800) / 86400)
  const bucket = (value: number, thresholds: number[]) =>
    thresholds.map((t) => Math.min(2, Math.max(-2, value - t)))
  const time = (iso: string) => Date.parse(iso) / 1000
  return ({ sample: { initialState, events } }: RehearsalScene) => {
    const first = time(events[0]!.occurredAt)
    const identities = new Map<string, number>()
    const days = new Map<number, number>()
    const login = new Map(
      initialState.users.map((u) => [u.userId, time(u.lastLogin ?? initialState.startAt)]),
    )
    const times = events.map((e) => time(e.occurredAt))
    const windowsAt = (at: number, thresholds: number[]) =>
      thresholds.length ? times.map((t) => bucket(t - at, thresholds)) : null
    const visits = events.map((e) => {
      if (!identities.has(e.userId)) identities.set(e.userId, identities.size)
      const at = time(e.occurredAt)
      if (!days.has(day(at))) days.set(day(at), days.size)
      if (e.type === 'user.login' || e.type === 'user.registered') login.set(e.userId, at)
      return [
        identities.get(e.userId),
        bucket(at - login.get(e.userId)!, elapsedBounds),
        windowsAt(at, waits),
        e.type === 'order.paid' ? windowsAt(at, windows) : null,
        e.type,
        absolute ? at : at === first ? 0 : bucket(at - first, waits),
        stock ? days.get(day(at)) : null,
        e.type !== 'order.paid'
          ? null
          : total
            ? e.paidAmountFen
            : bucket(e.paidAmountFen, amount),
      ]
    })
    const profiles = [...identities.keys()].map((id) => {
      const u = initialState.users.find((u) => u.userId === id)!
      const registered = time(u.registeredAt ?? initialState.startAt)
      const history = useHistory
        ? (initialState.orders ?? [])
            .filter((o) => o.userId === id)
            .map((o) => [
              time(o.occurredAt) >= registered,
              absolute
                ? first - time(o.occurredAt)
                : windowsAt(
                    time(o.occurredAt),
                    windows.flatMap((n) => [n, ...waits.map((w) => n - w)]),
                  ),
              total ? o.paidAmountFen : null,
            ])
            .sort()
        : null
      const inactive = first - time(u.lastLogin ?? initialState.startAt)
      return [
        reads('isMember') ? u.isMember : null,
        bucket(u.level ?? 0, levels),
        elapsed.length && absolute ? inactive : bucket(inactive, elapsedBounds),
        history,
      ]
    })
    const cap = events.length * nodes.filter((n) => n.type === 'coupon').length
    return JSON.stringify([Math.min(cap, initialState.openingStock), profiles, visits])
  }
}
