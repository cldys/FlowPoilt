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
