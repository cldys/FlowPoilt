import { z } from 'zod'
import {
  workflowDefinition,
  nodeTypes,
  type NodeType,
  type Port,
  type WorkflowDefinition,
} from './workflow/schema'
const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)
const time = z.iso.datetime({ offset: true }).refine((v) => Number.isFinite(Date.parse(v)))
const text = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((s) => !s.includes('\0'))
const amount = z.int().min(0).max(2147483647)
const common = { eventId: id, userId: id, occurredAt: time }
const order = { orderId: id, paidAmountFen: amount }
const event = z.discriminatedUnion('type', [
  z.strictObject({ ...common, type: z.literal('user.registered') }),
  z.strictObject({ ...common, type: z.literal('user.login') }),
  z.strictObject({ ...common, type: z.literal('manual') }),
  z.strictObject({ ...common, type: z.literal('order.paid'), ...order }),
])
export const simulationCase = z
  .strictObject({
    initialState: z.strictObject({
      startAt: time,
      openingStock: z.int().min(0).max(1000000),
      users: z
        .array(
          z.strictObject({
            userId: id,
            name: text.optional(),
            level: z.int().min(0).max(100).optional(),
            isMember: z.boolean(),
            registeredAt: time.optional(),
            lastLogin: time.optional(),
            points: amount.optional(),
          }),
        )
        .min(1)
        .max(100),
      orders: z
        .array(z.strictObject({ ...order, userId: id, occurredAt: time }))
        .max(500)
        .optional(),
    }),
    events: z.array(event).min(1).max(100),
  })
  .superRefine(({ initialState: s, events }, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message })
    const start = Date.parse(s.startAt)
    const users = new Set(s.users.map((u) => u.userId))
    if (users.size !== s.users.length) issue('用户编号重复')
    if (
      s.users.some((u) => [u.lastLogin, u.registeredAt].some((t) => t && Date.parse(t) > start))
    )
      issue('初始用户时间晚于起点')
    if (new Set(events.map((e) => e.eventId)).size !== events.length) issue('事件编号重复')
    if (events.some((e) => Date.parse(e.occurredAt) < start)) issue('事件早于起点')
    if (s.orders?.some((e) => Date.parse(e.occurredAt) > start)) issue('初始订单晚于起点')
    const all = [...events, ...(s.orders ?? [])]
    if (all.some((e) => !users.has(e.userId))) issue('事件或订单引用未知用户')
    const ids = all.flatMap((e) => ('orderId' in e ? [e.orderId] : []))
    if (new Set(ids).size !== ids.length) issue('订单编号重复')
  })
export const simulationCommand = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('step') }),
  z.strictObject({ mode: z.literal('next') }),
  z.strictObject({ mode: z.literal('until'), at: time }),
  z.strictObject({ mode: z.literal('all') }),
])
export type SimulationCommand = z.infer<typeof simulationCommand>
export const expectation = z.strictObject({
  eventId: id,
  userId: id,
  orderId: id.optional(),
  couponsFen: z.array(amount).max(100),
  points: z.int().nonnegative(),
  sms: z.int().min(0).max(100),
  pointEntries: z.int().min(0).max(100).optional(),
  actions: z
    .array(
      z.strictObject({
        kind: z.enum(['coupon', 'points', 'sms']),
        at: time.optional(),
      }),
    )
    .max(100)
    .optional(),
  path: z.array(z.enum(nodeTypes)).min(1).max(100).optional(),
  endNodeId: id.optional(),
  reason: text.optional(),
})
export const simulationExample = simulationCase.safeExtend({
  name: text,
  expected: z.array(expectation).min(1).max(100).optional(),
})
export type SimulationExample = z.infer<typeof simulationExample>
export type Expectation = z.infer<typeof expectation>
export function sameCouponAmounts(a: number[], b: number[]) {
  return a.length === b.length && a.slice().sort().join() === b.slice().sort().join()
}
export type AssertionResult = {
  eventId: string
  actual: Expectation
  differences: { field: string; message: string; nodeId: string }[]
}
export const simulationStart = simulationExample.safeExtend({
  workflowId: z.uuid(),
  definitionSnapshot: workflowDefinition,
  command: simulationCommand.optional(),
})
export const simulationAdvance = z.strictObject({
  version: z.int().nonnegative(),
  command: simulationCommand,
})
export type SimulationSummary = {
  id: string
  workflowId: string
  version: number
  name: string
  createdAt: string
  done: boolean
}
export type SimulationRun = SimulationSummary &
  SimulationCase & {
    definitionSnapshot: WorkflowDefinition
    state: SimulationState
    expected: Expectation[] | null
    assertions: AssertionResult[] | null
  }
export type SimulationCase = z.infer<typeof simulationCase>
export type SimulationEvent = SimulationCase['events'][number]
type Fields = Record<string, string | number | boolean>
export type SimulationStep = {
  at: number
  eventId: string
  nodeId: string
  type: NodeType
  variables: Fields
  output: Fields
  port?: Port | null
  wake?: number
  error?: string
  outcome?: string
}
export type SimulationAction = {
  eventId: string
  userId: string
  nodeId: string
  at: number
  outcome: string
} & (
  | { kind: 'coupon'; template: string; amountFen: number; limitKey: string }
  | { kind: 'points'; points: number }
  | { kind: 'sms'; message: string }
)
export type SimulationState = {
  now: number
  cursor: number
  done: boolean
  users: Array<{
    userId: string
    name: string
    level: number
    isMember: boolean
    points: number
    registeredAt: number
    lastLogin: number
  }>
  orders: Array<{ userId: string; orderId: string; paidAmountFen: number; at: number }>
  inventory: Array<{ template: string; remaining: number }>
  jobs: Array<{
    eventId: string
    nodeId: string | null
    readyAt: number
    outputs: Record<string, Fields>
    reason?: string
    error?: string
  }>
  steps: SimulationStep[]
  actions: SimulationAction[]
}
