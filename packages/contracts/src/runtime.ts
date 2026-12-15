import { z } from 'zod'
const key = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)
const base = {
  workflowId: z.uuid(),
  revision: z.int().positive().max(2147483647),
  eventId: key,
  userId: key,
  occurredAt: z.iso.datetime({ offset: true }).optional(),
  fault: z.enum(['points-timeout', 'points-down', 'coupon-response-lost']).optional(),
}
const order = { orderId: key, paidAmountFen: z.int().min(0).max(2147483647) }
export const demoOrder = z.strictObject({ userId: key, ...order })
export type DemoOrder = z.infer<typeof demoOrder>
export const eventInput = z.discriminatedUnion('type', [
  z.strictObject({ ...base, type: z.literal('user.registered') }),
  z.strictObject({ ...base, type: z.literal('order.paid'), ...order }),
])
export const manualInput = z.strictObject({ ...base, type: z.literal('manual') })
const publishedBase = {
  workflowId: base.workflowId,
  eventId: key,
  userId: key,
  occurredAt: base.occurredAt,
}
export const publishedInput = z.discriminatedUnion('type', [
  z.strictObject({ ...publishedBase, type: z.literal('user.registered') }),
  z.strictObject({ ...publishedBase, type: z.literal('order.paid'), ...order }),
  z.strictObject({ ...publishedBase, type: z.literal('manual') }),
])
export type PublishedEvent = z.infer<typeof publishedInput>
export type RuntimeEvent = z.infer<typeof eventInput> | z.infer<typeof manualInput>
export const inventoryInput = z.strictObject({
  workflowId: z.uuid(),
  template: z.string().min(1).max(120),
  remaining: z.int().min(0).max(1000000),
})
export const customerInput = z.strictObject({
  userId: key,
  name: z.string().trim().min(1).max(80),
  isMember: z.boolean(),
  level: z.int().min(0).max(100),
  lastLogin: z.iso.datetime({ offset: true }).optional(),
})

export const executionStatus = z.enum([
  'READY',
  'WAITING',
  'RETRYING',
  'FAILED',
  'CANCELLED',
  'SUCCEEDED',
])
export const executionFilter = z.strictObject({
  workflowId: z.uuid().optional(),
  revision: z
    .string()
    .regex(/^[1-9][0-9]{0,9}$/)
    .transform(Number)
    .pipe(base.revision)
    .optional(),
  source: z.enum(['published', 'test']).optional(),
})
export const executionSummary = z.object({
  id: z.uuid(),
  workflowId: z.uuid(),
  title: z.string(),
  revision: z.int(),
  eventId: key,
  userId: key,
  source: z.enum(['test', 'published']),
  orderId: key.nullable(),
  issued: z.int().nonnegative(),
  status: executionStatus,
  nodeId: z.string().nullable(),
  reason: z.string().nullable(),
  received: z.int(),
  version: z.int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  availableAt: z.iso.datetime().nullable(),
})
export const executionDetail = executionSummary.extend({
  usage: z.object({
    calls: z.int().nonnegative(),
    inputTokens: z.int().nonnegative().nullable(),
    outputTokens: z.int().nonnegative().nullable(),
  }),
  event: z.union([eventInput, manualInput]),
  events: z.array(
    z.object({
      seq: z.int(),
      kind: z.string(),
      payload: z.record(z.string(), z.unknown()),
      createdAt: z.iso.datetime(),
    }),
  ),
  steps: z.array(
    z.object({
      seq: z.int(),
      nodeId: z.string(),
      nodeType: z.string(),
      attempt: z.int(),
      status: z.string(),
      input: z.record(z.string(), z.unknown()),
      output: z.record(z.string(), z.unknown()).nullable(),
      port: z.string().nullable(),
      nextNode: z.string().nullable(),
      actionKey: z.string().nullable(),
      error: z.string().nullable(),
      startedAt: z.iso.datetime(),
      finishedAt: z.iso.datetime(),
    }),
  ),
  actions: z.array(
    z.object({
      seq: z.int(),
      nodeId: z.string(),
      kind: z.enum(['points', 'coupon', 'sms']),
      amount: z.int().nullable(),
      message: z.string().nullable(),
      template: z.string().nullable(),
      outcome: z.string(),
      actionKey: z.string(),
      createdAt: z.iso.datetime(),
    }),
  ),
})
export type ExecutionSummary = z.infer<typeof executionSummary>
export type ExecutionDetail = z.infer<typeof executionDetail>
export const demoSchema = z.object({
  customers: z.array(customerInput.extend({ points: z.number() })),
  inventory: z.array(inventoryInput),
})
