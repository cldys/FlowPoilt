import { z } from 'zod'
import { workflowDocument } from './workflow/schema'

const revision = z.int().positive().max(2147483647)
export const submissionInput = z.strictObject({ revision })
export const decisionInput = z.discriminatedUnion('decision', [
  z.strictObject({
    decision: z.literal('APPROVED'),
    comment: z.string().trim().max(500).default(''),
  }),
  z.strictObject({
    decision: z.literal('REJECTED'),
    comment: z.string().trim().min(1).max(500),
  }),
])
export const approvalSummary = z.object({
  id: z.uuid(),
  workflowId: z.uuid(),
  revision,
  title: z.string(),
  submitterId: z.uuid(),
  submitter: z.string(),
  submittedAt: z.iso.datetime(),
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']),
  reviewerId: z.uuid().nullable(),
  reviewer: z.string().nullable(),
  decidedAt: z.iso.datetime().nullable(),
  comment: z.string(),
})
export const approvalDetail = approvalSummary.extend({
  brief: z.string(),
  document: workflowDocument,
  report: z.object({ name: z.string(), total: z.int(), failed: z.int() }).nullable(),
  previous: z
    .object({ revision, title: z.string(), brief: z.string(), document: workflowDocument })
    .nullable(),
})
export type Approval = z.infer<typeof approvalSummary>
export const approverSchema = z.object({ id: z.uuid(), name: z.string() })
