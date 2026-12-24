import { z } from 'zod'
import { configUpdate } from './copilot'

const note = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((s) => !s.includes('\0'))
export const generalReviewResult = z.strictObject({
  summary: note,
  differences: z.array(note).max(20),
  questions: z.array(note).max(10),
  updates: z.array(configUpdate).max(20),
})
