import { z } from 'zod'
import { workflowDocument } from './workflow/schema'

const revision = z.int().positive().max(2147483647)
export const releaseInput = z.strictObject({ revision, approvalId: z.uuid() })
export const restoreInput = z.strictObject({ revision, baseRevision: revision })
export const releaseSchema = z.object({
  revision,
  title: z.string(),
  approvalId: z.uuid(),
  publisher: z.string(),
  reviewer: z.string(),
  publishedAt: z.iso.datetime(),
  current: z.boolean(),
})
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
const reportTotals = z.object({ name: z.string(), total: z.int(), failed: z.int() })
const frozenReport = reportTotals.extend({
  scope: z.literal('full'),
  createdAt: z.iso.datetime(),
  passed: z.int(),
  technical: z.int(),
  errors: z.int(),
  risk: z.int(),
  unverified: z.int(),
  questions: z.int(),
  pending: z.literal(0),
})
const previousReport = reportTotals.extend({
  scope: z.literal('full').optional(),
  createdAt: z.undefined().optional(),
})
export const approvalDetail = approvalSummary.extend({
  workflowDeleted: z.boolean().optional(),
  brief: z.string(),
  document: workflowDocument,
  report: z.union([frozenReport, previousReport]).nullable(),
  previous: z
    .object({ revision, title: z.string(), brief: z.string(), document: workflowDocument })
    .nullable(),
})
export type Approval = z.infer<typeof approvalSummary>

// Approval records contain only the evidence published with that submission.
const sceneVerdict = z.enum(['passed', 'failed', 'risk', 'unverified'])
const approvalScene = z.object({
  name: z.string(),
  verdict: sceneVerdict,
  technical: z.boolean(),
  ai: z.boolean(),
  error: z.string().optional(),
  events: z.array(
    z.object({
      title: z.string(),
      expected: z.array(z.string()),
      actual: z.array(z.string()),
      checks: z.array(z.object({ status: sceneVerdict, message: z.string() })),
    }),
  ),
})
export type ApprovalScene = z.infer<typeof approvalScene>
export const approvalScenes = z.object({ scenes: z.array(approvalScene).nullable() })

export const approverSchema = z.object({ id: z.uuid(), name: z.string() })

// Keep PostgreSQL bigint identities lossless on both sides of the JSON boundary.
export const timelineCursor = z
  .string()
  .regex(/^[1-9]\d{0,18}$/)
  .refine((id) => id.length < 19 || id <= '9223372036854775807')
export const timelinePageSize = 20
export const campaignTimeline = z.object({
  items: z
    .array(
      z.object({
        id: timelineCursor,
        action: z.enum([
          'workflow.created',
          'workflow.updated',
          'workflow.restored',
          'workflow.published',
          'approval.submitted',
          'approval.approved',
          'approval.rejected',
        ]),
        actor: z.string(),
        createdAt: z.iso.datetime(),
        revision: revision.nullable(),
        sourceRevision: revision.nullable(),
        comment: z.string().nullable(),
      }),
    )
    .max(timelinePageSize),
  nextCursor: timelineCursor.nullable(),
})
export type CampaignTimeline = z.infer<typeof campaignTimeline>
