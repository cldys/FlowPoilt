import {
  matches,
  registry,
  validateGraph,
  workflowDefinition,
  type Condition,
  type Expectation,
  type Port,
  type ReviewField,
  type SimulationEvent,
  type SimulationExample,
  type WorkflowDefinition,
  type WorkflowNode,
} from '@flowpilot/contracts'
import { couponLimitKey } from '@flowpilot/workflow-engine'

const day = 86400000
type Sample = Pick<SimulationExample, 'initialState' | 'events'>
type Prediction = Expectation & { uncertain?: ReviewField[] }
type Pending = {
  event: Exclude<SimulationEvent, { type: 'user.login' }>
  at: number
  node: WorkflowNode
  fields: Record<string, unknown>
  prediction: Prediction
}

// Unavailable text and classification outputs do not decide a branch if a
// known field already satisfies an OR group or rules out an AND group.
function decide(group: Condition, fields: Record<string, unknown>): boolean | undefined {
  const decisive = group.logic === 'or'
  let unknown = false
  for (const rule of group.rules) {
    const result =
      'logic' in rule
        ? decide(rule, fields)
        : Object.hasOwn(fields, rule.field)
          ? matches({ logic: group.logic, rules: [rule] }, fields)
          : undefined
    if (result === decisive) return result
    if (result === undefined) unknown = true
  }
  return unknown ? undefined : !decisive
}

// A query sees all input events up to and including its own deadline. Later
// queries may see a different history without changing earlier field values.
function query(
  node: Extract<WorkflowNode, { type: 'user' | 'orders' }>,
  userId: string,
  at: number,
  { initialState, events }: Sample,
) {
  const user = initialState.users.find((u) => u.userId === userId)!
  const prior = events.filter((e) => e.userId === userId && Date.parse(e.occurredAt) <= at)
  const orders = [
    ...(initialState.orders ?? []).filter((o) => o.userId === userId),
    ...prior.filter((e) => e.type === 'order.paid'),
  ]
  if (node.type === 'user') {
    const login = prior
      .filter((e) => e.type === 'user.login' || e.type === 'user.registered')
      .at(-1)
    return {
      isMember: user.isMember,
      level: user.level ?? 0,
      name: user.name ?? userId,
      totalFen: orders.reduce((total, o) => total + o.paidAmountFen, 0),
      inactiveDays:
        (at - Date.parse(login?.occurredAt ?? user.lastLogin ?? initialState.startAt)) / day,
    }
  }
  const registered = prior.filter((e) => e.type === 'user.registered').at(-1)
  const since = {
    sinceRegistration: Date.parse(
      registered?.occurredAt ?? user.registeredAt ?? initialState.startAt,
    ),
    last30days: at - 30 * day,
    last90days: at - 90 * day,
    all: -Infinity,
  }[node.config.period]
  const count = orders.filter((o) => Date.parse(o.occurredAt) >= since).length
  return { count, hasPaid: count > 0 }
}

// Calculate only what the source rules and synthetic inputs establish. No
// execution, model replies or previous expectations enter this calculation.
export function flowExpectations(
  definition: WorkflowDefinition,
  { initialState, events }: Sample,
): Map<string, Prediction> {
  const results = new Map<string, Prediction>()
  if (!workflowDefinition.safeParse(definition).success || validateGraph(definition).length)
    return results
  const entry = definition.nodes.find((n) => registry[n.type].group === '触发')!
  const trigger =
    entry.type === 'paid'
      ? 'order.paid'
      : entry.type === 'register'
        ? 'user.registered'
        : 'manual'
  const nodes = new Map(definition.nodes.map((n) => [n.id, n]))
  const routes = new Map(definition.edges.map((e) => [e.source + '.' + e.sourcePort, e.target]))
  const inventory = new Map<
    string,
    { remaining: number; claimed: Set<string>; possible: Set<string> }
  >()
  function coupon(node: Extract<WorkflowNode, { type: 'coupon' }>, event: Pending['event']) {
    const { template, limit } = node.config
    let stock = inventory.get(template)
    if (!stock) {
      stock = { remaining: initialState.openingStock, claimed: new Set(), possible: new Set() }
      inventory.set(template, stock)
    }
    const key = couponLimitKey(limit, event, Date.parse(event.occurredAt))
    return { stock, claim: JSON.stringify([event.userId, key]) }
  }
  const timeline = [...events].sort(
    (a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt),
  )
  const pending: Pending[] = []
  for (const event of timeline) {
    if (event.type !== trigger) continue
    const { eventId, userId } = event
    const ids = {
      eventId,
      userId,
      ...(event.type === 'order.paid' ? { orderId: event.orderId } : {}),
    }
    pending.push({
      event,
      node: entry,
      at: Date.parse(event.occurredAt),
      fields: {},
      prediction: { ...ids, couponsFen: [], points: 0, sms: 0 },
    })
  }
  // Only downstream actions can change a total. Preserve independent benefits
  // already established, even if another field or the exit is unresolved.
  function unknown(job: Pending) {
    const reachable = new Set([job.node.id])
    const fields = new Set<ReviewField>(job.prediction.uncertain)
    for (const id of reachable) {
      const node = nodes.get(id)!
      if (node.type === 'coupon') {
        const { stock, claim } = coupon(node, job.event)
        if (stock.remaining && !stock.claimed.has(claim)) {
          fields.add('couponsFen')
          stock.possible.add(claim)
        }
      } else if (node.type === 'points' || node.type === 'sms') fields.add(node.type)
      for (const edge of definition.edges) if (edge.source === id) reachable.add(edge.target)
    }
    results.set(job.event.eventId, {
      ...job.prediction,
      uncertain: fields.size ? [...fields] : ['reason'],
    })
    pending.splice(pending.indexOf(job), 1)
  }
  while (pending.length) {
    // Keep trigger order on ties. A delayed action may follow a later trigger.
    const job = pending.reduce((a, b) => (a.at <= b.at ? a : b))
    const { node, event, at, fields, prediction } = job
    const prefix = node.id + '.'
    let port: Port = 'next'
    let refusal: string | undefined
    switch (node.type) {
      case 'paid':
      case 'register':
      case 'manual':
        for (const [key, value] of Object.entries(event)) fields[prefix + key] = value
        break
      case 'user':
      case 'orders': {
        const data = query(node, event.userId, at, { initialState, events: timeline })
        for (const [key, value] of Object.entries(data)) fields[prefix + key] = value
        break
      }
      case 'condition': {
        const decision = decide(node.config.when, fields)
        if (decision === undefined) {
          unknown(job)
          continue
        }
        port = decision ? 'yes' : 'no'
        break
      }
      case 'coupon': {
        const { stock, claim } = coupon(node, event)
        // Each possible claim consumes at most one coupon. A different
        // claimant is unaffected when even the worst case leaves stock.
        if (stock.claimed.has(claim)) refusal = '已领取'
        else if (!stock.remaining) refusal = '库存不足'
        else if (stock.possible.has(claim) || stock.possible.size >= stock.remaining) {
          // The next node still runs. Leave issued unknown so that only a
          // condition depending on it can make later actions uncertain.
          stock.possible.add(claim)
          prediction.uncertain = ['couponsFen']
          break
        } else {
          stock.claimed.add(claim)
          stock.remaining--
          prediction.couponsFen.push(node.config.amountFen)
        }
        fields[prefix + 'issued'] = !refusal
        break
      }
      case 'points':
        prediction.points += node.config.points
        break
      case 'sms':
        prediction.sms++
        break
      case 'delay':
        job.at +=
          node.config.duration *
          { seconds: 1000, minutes: 60000, hours: 3600000, days: day }[node.config.unit]
        if (!Number.isFinite(new Date(job.at).getTime())) {
          pending.splice(pending.indexOf(job), 1)
          continue
        }
        break
      case 'until':
        job.at = Math.max(at, Date.parse(node.config.at))
        break
      case 'end':
        results.set(event.eventId, prediction)
        pending.splice(pending.indexOf(job), 1)
        continue
    }
    job.node = nodes.get(routes.get(prefix + port)!)!
    if (job.node.type === 'end') {
      prediction.endNodeId = job.node.id
      if (node.type !== 'coupon') prediction.reason = job.node.config.reason.trim()
      else if (refusal) prediction.reason = refusal
    }
  }
  return results
}
