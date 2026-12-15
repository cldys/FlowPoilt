import {
  simulationCase,
  simulationCommand,
  workflowDefinition,
  type SimulationState,
  type SimulationCase,
  type SimulationEvent,
  type SimulationStep,
  type WorkflowDefinition,
} from '@flowpilot/contracts'
import {
  compileWorkflow,
  couponLimitKey,
  EngineError,
  performRequest,
  endReason,
  type NodeServices,
  type Values,
  type TriggerEvent,
  type ServiceReply,
} from '@flowpilot/workflow-engine'

const day = 86400000
export type Simulation = SimulationCase & {
  definitionSnapshot: WorkflowDefinition
  state: SimulationState
}
export class SimulationError extends Error {}
export { assess } from './assertions'
export function trigger(type: SimulationEvent['type']): 'register' | 'manual' | 'paid' | null {
  return (
    {
      'user.registered': 'register',
      'user.login': null,
      'order.paid': 'paid',
      manual: 'manual',
    } as const
  )[type]
}
export function newSimulation(definition: unknown, input: unknown): Simulation {
  const definitionSnapshot = workflowDefinition.parse(definition)
  const graph = compileWorkflow(definitionSnapshot)
  const { initialState, events } = simulationCase.parse(input)
  const count = events.filter((e) => trigger(e.type) === graph.trigger).length
  if (!count) throw new SimulationError('没有与流程触发节点匹配的事件')
  if (count * definitionSnapshot.nodes.length > 2500)
    throw new SimulationError('本轮节点总量过大，请拆分用例')
  events.sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))
  const now = Date.parse(initialState.startAt)
  const templates = new Set(
    definitionSnapshot.nodes.flatMap((n) => (n.type === 'coupon' ? [n.config.template] : [])),
  )
  return {
    definitionSnapshot,
    initialState,
    events,
    state: {
      now,
      cursor: 0,
      done: false,
      jobs: [],
      steps: [],
      actions: [],
      inventory: Array.from(templates, (template) => ({
        template,
        remaining: initialState.openingStock,
      })),
      users: initialState.users.map((u) => ({
        userId: u.userId,
        name: u.name ?? u.userId,
        isMember: u.isMember,
        level: u.level ?? 0,
        points: u.points ?? 0,
        registeredAt: u.registeredAt ? Date.parse(u.registeredAt) : now,
        lastLogin: u.lastLogin ? Date.parse(u.lastLogin) : now,
      })),
      orders: (initialState.orders ?? []).map(({ occurredAt, ...o }) => ({
        ...o,
        at: Date.parse(occurredAt),
      })),
    },
  }
}

class PointsTimeout extends Error {}
function sandbox(
  state: SimulationState,
  event: TriggerEvent & { occurredAt: string },
  timeoutPoints: boolean,
): NodeServices {
  const { userId, eventId } = event
  const user = state.users.find((u) => u.userId === userId)!
  const orders = () => state.orders.filter((o) => o.userId === userId && o.at <= state.now)
  return {
    now: () => state.now,
    category(categories) {
      const count = orders().filter((o) => o.at >= state.now - 90 * day).length
      const label = count >= 5 ? '高频' : count ? '一般' : '低频'
      return categories.includes(label) ? label : categories[0]!
    },
    query(node): Values {
      if (node.type === 'user') {
        return {
          name: user.name,
          level: user.level,
          isMember: user.isMember,
          totalFen: orders().reduce((a, o) => a + o.paidAmountFen, 0),
          inactiveDays: Math.max(0, (state.now - user.lastLogin) / day),
        }
      }
      const from =
        node.config.period === 'sinceRegistration'
          ? user.registeredAt
          : node.config.period === 'last30days'
            ? state.now - 30 * day
            : node.config.period === 'last90days'
              ? state.now - 90 * day
              : -Infinity
      const count = orders().filter((o) => o.at >= from).length
      return { count, hasPaid: count > 0 }
    },
    action(node) {
      const base = { userId, eventId, nodeId: node.id, at: state.now }
      if (node.type === 'coupon') {
        const { template, amountFen, limit } = node.config
        const limitKey = couponLimitKey(limit, event, Date.parse(event.occurredAt))
        const stock = state.inventory.find((i) => i.template === template)!
        const prior = state.actions.some(
          (a) =>
            a.kind === 'coupon' &&
            a.template === template &&
            a.userId === userId &&
            a.limitKey === limitKey &&
            a.outcome === '已发放',
        )
        const outcome = prior ? '已领取' : stock.remaining ? '已发放' : '库存不足'
        if (outcome === '已发放') stock.remaining--
        state.actions.push({ ...base, kind: 'coupon', template, amountFen, limitKey, outcome })
        return outcome
      }
      if (node.type === 'points') {
        if (timeoutPoints) throw new PointsTimeout()
        user.points += node.config.points
        state.actions.push({
          ...base,
          kind: 'points',
          points: node.config.points,
          outcome: '已入账',
        })
        return '已入账'
      }
      state.actions.push({
        ...base,
        kind: 'sms',
        message: node.config.message,
        outcome: '已模拟发送',
      })
      return '已模拟发送'
    },
  }
}

function accept(
  state: SimulationState,
  e: SimulationEvent,
  graph: ReturnType<typeof compileWorkflow>,
) {
  const user = state.users.find((u) => u.userId === e.userId)!
  if (e.type === 'user.registered') user.registeredAt = user.lastLogin = state.now
  if (e.type === 'user.login') user.lastLogin = state.now
  if (e.type === 'order.paid')
    state.orders.push({
      userId: e.userId,
      orderId: e.orderId,
      at: state.now,
      paidAmountFen: e.paidAmountFen,
    })
  if (trigger(e.type) === graph.trigger)
    state.jobs.push({
      eventId: e.eventId,
      readyAt: state.now,
      nodeId: graph.entry,
      outputs: {},
    })
}
async function step(
  sim: Simulation,
  graph: ReturnType<typeof compileWorkflow>,
  job: SimulationState['jobs'][number],
  timeoutPoints: boolean,
) {
  const { state, definitionSnapshot } = sim
  const nodeId = job.nodeId!
  const event = sim.events.find((e) => e.eventId === job.eventId)!
  if (event.type === 'user.login') throw new SimulationError('登录不能独立触发流程')
  const trace: SimulationStep = {
    at: state.now,
    eventId: job.eventId,
    nodeId,
    type: definitionSnapshot.nodes.find((n) => n.id === nodeId)!.type,
    variables: {},
    output: {},
  }
  try {
    let result = graph.step(nodeId, job.outputs)
    trace.variables = result.variables
    let reply: ServiceReply | undefined
    if (result.status === 'request') {
      reply = await performRequest(result.node, event, sandbox(state, event, timeoutPoints))
      result = graph.step(nodeId, job.outputs, { nodeId, output: reply.output })
    }
    if (result.status === 'request') throw new SimulationError('节点未完成')
    trace.port = result.port
    trace.output = result.output
    if (reply?.wake) trace.wake = reply.wake.getTime()
    if (reply?.outcome) trace.outcome = reply.outcome
    job.outputs[nodeId] = {
      ...result.output,
      ...(reply?.outcome ? { outcome: reply.outcome } : {}),
    }
    if (result.status === 'end')
      trace.outcome = job.reason = endReason(
        definitionSnapshot,
        job.outputs,
        nodeId,
        result.reason,
      )
    job.nodeId = result.nextNodeId
    job.readyAt = trace.wake ?? state.now
  } catch (e) {
    if (e instanceof PointsTimeout) {
      trace.error = '模拟积分超时 · 未入账'
      state.steps.push(trace)
      return 'timeout'
    }
    if (!(e instanceof EngineError)) throw e
    job.error = trace.error = e.message
    job.nodeId = null
  }
  state.steps.push(trace)
}

function firstPending(state: SimulationState) {
  // Equal times keep the original trigger order, including after JSON round trips.
  let first: SimulationState['jobs'][number] | undefined
  for (const j of state.jobs) if (j.nodeId && (!first || j.readyAt < first.readyAt)) first = j
  return first
}
export function nextTime({ state, events }: Simulation) {
  const event = events[state.cursor]
  return Math.min(
    event ? Date.parse(event.occurredAt) : Infinity,
    firstPending(state)?.readyAt ?? Infinity,
  )
}
// Only the caller's private run state changes. No wall clock, queue or database access.
export async function advanceSimulation(
  sim: Simulation,
  command: unknown,
  options?: { pointTimeouts: 1 | 3 },
) {
  // Only the scenario adapter can opt in. Leave the job on the failed node until resumed.
  let failures = 0
  const cmd = simulationCommand.parse(command)
  const { state, events } = sim
  const graph = compileWorkflow(sim.definitionSnapshot)
  const target =
    cmd.mode === 'until' ? Date.parse(cmd.at) : cmd.mode === 'next' ? nextTime(sim) : Infinity
  if (target < state.now) throw new SimulationError('虚拟时钟不能倒退')
  while (true) {
    const at = nextTime(sim)
    if (!Number.isFinite(at) || at > target) break
    state.now = at
    // All business events at the boundary are visible to a waking query.
    while (state.cursor < events.length && Date.parse(events[state.cursor]!.occurredAt) === at)
      accept(state, events[state.cursor++]!, graph)
    const job = firstPending(state)
    if (job && job.readyAt === at) {
      const outcome = await step(sim, graph, job, !!options)
      if (outcome === 'timeout') {
        failures++
        job.readyAt = state.now + 1000 * 2 ** (failures - 1)
        if (failures === options?.pointTimeouts) break
      }
      if (cmd.mode === 'step') break
    }
  }
  if (cmd.mode === 'until') state.now = target
  state.done = !Number.isFinite(nextTime(sim))
  return state
}
