import { z } from 'zod'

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
