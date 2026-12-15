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
export type SceneMeta = {
  duplicateCount?: number
  step: number
  mode: string
  layout: WorkflowDocument['layout']
}
export type SceneRun = Omit<SimulationRun, 'workflowId'> & { meta: SceneMeta }
export type SceneHistory = Pick<SceneRun, 'id' | 'createdAt' | 'name' | 'done'>
export type Scene = SceneProgress & {
  seed: ScenarioSeed
  draft: WorkflowDocument
  correction?: import('./copilot').Proposal['changes']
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
    mode: z.enum(['normal', 'lastTwo', 'scheduled', 'exhaust']).default('normal'),
  }),
  z.strictObject({
    action: z.literal('levels'),
    users: z
      .array(z.enum(['U02', 'U03', 'U04', 'U05']))
      .min(1)
      .max(4),
    cutoff: z.union([z.literal(3), z.literal(4)]),
  }),
  z.strictObject({ action: z.literal('variant'), alternate: z.boolean() }),
  z.strictObject({ action: z.literal('tomorrow') }),
  z.strictObject({ action: z.literal('repeat'), eventId: z.literal('E-O03') }),
  z.strictObject({ action: z.literal('next') }),
  z.strictObject({ action: z.literal('all') }),
])
export type SceneAction = z.infer<typeof sceneAction>
export const runScene = sceneWrite.extend({ command: sceneAction })

export const rewardEdit = sceneWrite.extend({
  decision: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('accept') }),
    z.strictObject({ kind: z.literal('reject') }),
    z.strictObject({
      kind: z.literal('manual'),
      operator: z.enum(['gt', 'gte']),
      limit: z.enum(['day', 'campaign']),
    }),
  ]),
})
export type RewardDecision = z.infer<typeof rewardEdit>['decision']
export const resetScene = sceneWrite.extend({ confirm: z.literal(true) })

export const resetMine = z.strictObject({
  key: z.uuid(),
  confirm: z.literal(true),
  sessions: z
    .array(sceneWrite.omit({ key: true }).extend({ id: z.uuid(), code: scenarioCode }))
    .min(1)
    .max(6),
})
export const copyScene = sceneWrite.extend({ guest: z.boolean() })
