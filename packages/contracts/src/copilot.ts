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
  | { type: 'done'; messageId: string; call?: AiCall }
