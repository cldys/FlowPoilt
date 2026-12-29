import { z } from 'zod'
import { simulationExample } from './simulation'

const label = (size: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(size)
    .refine((s) => !s.includes('\0'))

export const reviewField = z.enum(['couponsFen', 'points', 'sms', 'reason'])
const fieldRef = z.strictObject({
  eventId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  field: reviewField,
})

// A scene is the smallest selectable unit. Its events share one ledger and clock.
export const rehearsalScene = z
  .strictObject({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    name: label(120),
    purpose: label(300),
    origin: label(120),
    angles: z.array(label(40)).max(20),
    targetNodeId: label(64).optional(),
    question: label(300).optional(),
    expectationSource: z.literal('ai').optional(),
    // Absent on older cases. Empty when the rules resolve every suggested field.
    uncertainFields: z
      .array(fieldRef.extend({ fixedExit: z.literal(true).optional() }))
      .max(400)
      .optional(),
    risk: fieldRef.optional(),
    editedFields: z.array(fieldRef).max(400).optional(),
    check: z.enum(['business', 'stock', 'timing', 'recipient', 'points']).optional(),
    sample: simulationExample,
  })
  .superRefine((scene, ctx) => {
    const { sample, expectationSource, uncertainFields, question, risk, editedFields } = scene
    if (
      (expectationSource === 'ai' && (!sample.expected || !!question !== !!risk)) ||
      (uncertainFields &&
        (expectationSource !== 'ai' ||
          new Set(uncertainFields.map((f) => f.eventId + '.' + f.field)).size !==
            uncertainFields.length ||
          uncertainFields.some(({ eventId, field, fixedExit }) => {
            const expected = sample.expected?.find((e) => e.eventId === eventId)
            return (
              !expected ||
              (fixedExit && (field === 'reason' || !expected.endNodeId)) ||
              editedFields?.some((c) => c.eventId === eventId && c.field === field)
            )
          }))) ||
      editedFields?.some(
        ({ eventId, field }) =>
          expectationSource !== 'ai' ||
          !sample.expected?.some((e) => e.eventId === eventId) ||
          (risk?.eventId === eventId && risk.field === field),
      ) ||
      (risk &&
        (expectationSource !== 'ai' ||
          !question ||
          !sample.expected?.some((e) => e.eventId === risk.eventId)))
    )
      ctx.addIssue({
        code: 'custom',
        path: ['sample', 'expected'],
        message: '请核对用例预期及待确认问题对应的触发事件',
      })
    const seen = new Set<string>()
    for (const [i, item] of (sample.expected ?? []).entries()) {
      const event = sample.events.find((e) => e.eventId === item.eventId)
      if (
        !event ||
        seen.has(item.eventId) ||
        event.userId !== item.userId ||
        (event.type === 'order.paid' ? event.orderId : undefined) !== item.orderId
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['sample', 'expected', i],
          message: '请核对事件、用户、订单与预期的对应关系',
        })
      }
      const entries =
        item.pointEntries ?? item.actions?.filter((a) => a.kind === 'points').length
      if (
        entries !== undefined &&
        (Boolean(entries) !== Boolean(item.points) || entries > item.points)
      )
        ctx.addIssue({
          code: 'custom',
          path: ['sample', 'expected', i, 'pointEntries'],
          message: '每次入账至少 1 积分，请核对积分与次数',
        })
      if (event && item.actions) {
        const counts = { sms: 0, coupon: 0, points: 0 }
        let last = Date.parse(event.occurredAt)
        for (const action of item.actions) {
          counts[action.kind]++
          if (!action.at) continue
          const at = Date.parse(action.at)
          if (at < last)
            ctx.addIssue({
              code: 'custom',
              path: ['sample', 'expected', i, 'actions'],
              message: '请按事件触发后的时间顺序填写动作',
            })
          last = at
        }
        if (
          counts.coupon !== item.couponsFen.length ||
          counts.sms !== item.sms ||
          counts.points !== entries
        )
          ctx.addIssue({
            code: 'custom',
            path: ['sample', 'expected', i, 'actions'],
            message: '动作次数和预期发放数量不符',
          })
      }
      seen.add(item.eventId)
    }
  })

export type RehearsalScene = z.infer<typeof rehearsalScene>

export function sameRehearsalRules(a: string, b: string) {
  const normalize = (v: string) => v.trim().replace(/\r\n?/g, '\n')
  return normalize(a) === normalize(b)
}
