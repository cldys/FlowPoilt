import { z } from 'zod'
import { workflowDocument } from './workflow/schema'
export const aiSession = z.strictObject({ workflowId: z.uuid() })
export const aiInput = z.strictObject({
  instruction: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .regex(/^[^\0]+$/),
  revision: z.int().positive(),
  document: workflowDocument,
  source: z.enum(['demo', 'model']),
})
export type AiInput = z.infer<typeof aiInput>
export type AiCall = {
  id: string
  attempt: number
  model: string
  promptVersion: string
  status: string
  providerId?: string
  inputTokens?: number
  outputTokens?: number
  elapsedMs: number
}
export type AiEvent =
  | { type: 'tool' | 'text' | 'error'; text: string }
  | { type: 'done'; messageId: string; call?: AiCall; patch?: Proposal }

const money = z.int().positive().max(999999999)
export const proposalCommand = z.strictObject({
  edit: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('reward'), thresholdFen: money, couponFen: money }),
    z.strictObject({ kind: z.literal('threshold'), thresholdFen: money }),
    z.strictObject({ kind: z.literal('face'), couponFen: money }),
  ]),
})
export type Command = z.infer<typeof proposalCommand>['edit']
export const proposalTool = {
  name: 'propose',
  description:
    '只生成预览。空画布 reward 表示会员单笔实付满额发券，活动期间每人一次。threshold 只调门槛，face 只调面额。金额用分。缺少信息时先询问。',
  parameters: z.toJSONSchema(proposalCommand),
}
export const decideProposal = z.discriminatedUnion('decision', [
  z.strictObject({ decision: z.literal('reject') }),
  z.strictObject({
    decision: z.literal('apply'),
    document: workflowDocument,
    revision: z.int().positive(),
  }),
])
export type Proposal = {
  revision: number
  before: z.infer<typeof workflowDocument>
  after: z.infer<typeof workflowDocument>
  changes: { nodeId: string; label: string; from: string; to: string; reason?: string }[]
}
export const rewardBrief =
  '订单支付成功后，查询用户是否为会员。会员单笔实付满 100 元，发一张 20 元券。每人整个活动期间只能领一次。不满足就结束。'
