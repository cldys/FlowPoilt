import { z } from 'zod'

export const healthSchema = z.object({
  ready: z.boolean(),
  checks: z.object({ postgres: z.boolean(), redis: z.boolean(), worker: z.boolean() }),
})
export type Health = z.infer<typeof healthSchema>
