import { z } from 'zod'
import { approvalSummary } from './approval'
import { workflowDocument } from './workflow/schema'
export * from './workflow/schema'
export * from './workflow/validate'
export * from './workflow/templates'
export * from './runtime'
export * from './simulation'
export * from './rehearsal'
export * from './rehearsal-api'
export * from './preflight-local'
export * from './preflight-generation'
export * from './copilot'
export * from './approval'

export const healthSchema = z.object({
  ready: z.boolean(),
  checks: z.object({ postgres: z.boolean(), redis: z.boolean(), worker: z.boolean() }),
})
export type Health = z.infer<typeof healthSchema>

export const loginSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    password: z.string().min(1).max(256),
  })
  .strict()
export type LoginInput = z.infer<typeof loginSchema>
export const profileSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  displayName: z.string(),
  roles: z.array(z.string()),
  permissions: z.array(z.string()),
})
export type Profile = z.infer<typeof profileSchema>

export const draftInput = z
  .object({ title: z.string().trim().min(1).max(80), brief: z.string().trim().max(2000) })
  .strict()
export const draftCreate = draftInput.extend({ document: workflowDocument.optional() })
export const draftUpdate = draftCreate.extend({ baseRevision: z.number().int().positive() })
export const draftSchema = draftInput.extend({
  id: z.uuid(),
  revision: z.number().int().positive(),
  updatedAt: z.iso.datetime(),
  publishedRevision: z.int().positive().nullable().optional(),
  publishedTitle: z.string().nullable().optional(),
})
export type Draft = z.infer<typeof draftSchema>
export const campaignSummary = draftSchema.extend({
  canDelete: z.boolean().optional(),
  revisionStatus: z.enum(['DRAFT', ...approvalSummary.shape.status.options, 'PUBLISHED']),
})
export const detailSchema = draftSchema.extend({ document: workflowDocument })
export type DraftDetail = z.infer<typeof detailSchema>
export type DraftInput = z.infer<typeof draftInput>
export const activitySchema = z.object({
  action: z.string(),
  resourceId: z.uuid().nullable(),
  title: z.string().nullable(),
  createdAt: z.iso.datetime(),
})
