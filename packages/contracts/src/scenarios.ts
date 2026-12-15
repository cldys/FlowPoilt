import { z } from 'zod'
import type { SimulationRun, SimulationExample } from './simulation'
import type { WorkflowDocument } from './workflow/schema'
export const scenarioCode = z.enum(['S01', 'S02', 'S03', 'S04', 'S05', 'S06'])
export type ScenarioCode = z.infer<typeof scenarioCode>
export type ScenarioCard = {
  code: ScenarioCode
  version: number
  title: string
  goal: string
  data: string
  result: string
  steps: string[]
}
export type ScenarioSeed = {
  card: ScenarioCard
  sample: SimulationExample
  original: WorkflowDocument
}
export type SceneProgress = {
  id: string
  code: ScenarioCode
  generation: number
  revision: number
  runId: string | null
}
export type SceneMeta = { step: number; mode: string; layout: WorkflowDocument['layout'] }
export type SceneRun = Omit<SimulationRun, 'workflowId'> & { meta: SceneMeta }
export type SceneHistory = Pick<SceneRun, 'id' | 'createdAt' | 'name' | 'done'>
export type Scene = SceneProgress & {
  seed: ScenarioSeed
  draft: WorkflowDocument
  current: SceneRun | null
  history: SceneHistory[]
}
export const beginScene = z.strictObject({ key: z.uuid(), version: z.int().positive() })
export const sceneWrite = z.strictObject({
  key: z.uuid(),
  generation: z.int().positive(),
  revision: z.int().nonnegative(),
  runId: z.uuid().nullable(),
})
export const sceneAction = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('start'),
    mode: z.enum(['normal', 'lastTwo']).default('normal'),
  }),
  z.strictObject({ action: z.literal('next') }),
  z.strictObject({ action: z.literal('all') }),
])
export type SceneAction = z.infer<typeof sceneAction>
export const runScene = sceneWrite.extend({ command: sceneAction })
