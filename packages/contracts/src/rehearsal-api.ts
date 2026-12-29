import { z } from 'zod'
import { rehearsalScene, reviewField, type RehearsalScene } from './rehearsal'
import {
  simulationCommand,
  type AssertionResult,
  type Expectation,
  type SimulationState,
} from './simulation'
import { workflowDefinition, type WorkflowDefinition } from './workflow/schema'

const sceneId = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)
const request = { workflowId: z.uuid(), requestId: z.uuid() }
const generation = z.strictObject({
  requested: z.int().min(1).max(20),
  valid: z.int().min(1).max(20),
  notice: z
    .string()
    .max(2000)
    .regex(/^[^\0]*$/),
})
export const rehearsalSave = z
  .strictObject({
    ...request,
    sourceDefinition: workflowDefinition.optional(),
    generation: generation.optional(),
    baseId: z.uuid().optional(),
    copyOf: z.uuid().optional(),
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[^\0]+$/),
    brief: z
      .string()
      .max(2000)
      .regex(/^[^\0]*$/),
    scenes: z
      .array(rehearsalScene)
      .min(1)
      .max(50)
      .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length, '场景编号重复'),
  })
  .refine((r) => !r.baseId || !r.copyOf, '复制和保存新版本请分别操作')

export const rehearsalStart = z
  .strictObject({
    ...request,
    setVersionId: z.uuid(),
    definitionSnapshot: workflowDefinition,
    sceneIds: z
      .array(sceneId)
      .min(1)
      .max(50)
      .refine((ids) => new Set(ids).size === ids.length, '请勿重复选择场景'),
    command: simulationCommand.optional(),
  })
  .refine((r) => !r.command || r.sceneIds.length === 1, '调试时请选择一个完整场景')

export const rehearsalAdvance = z.strictObject({
  version: z.int().nonnegative(),
  command: simulationCommand.optional(),
})

const page = {
  workflowId: z.uuid(),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
}
export const rehearsalSetsQuery = z.strictObject(page)
export const rehearsalRunsQuery = z.strictObject({
  ...page,
  scope: z.enum(['full', 'partial', 'debug']).optional(),
  done: z.enum(['true', 'false']).optional(),
})

export type RehearsalSave = z.infer<typeof rehearsalSave>
export type RehearsalStart = z.infer<typeof rehearsalStart>
export type RehearsalAdvance = z.infer<typeof rehearsalAdvance>
export type RehearsalPage<T> = { items: T[]; total: number }
export type RehearsalSetSnapshot = {
  id: string
  workflowId: string
  setId: string
  version: number
  name: string
  brief: string
  createdAt: string
  sourceDefinition?: WorkflowDefinition | null
  generation?: z.infer<typeof generation> | null
  carried?: Array<CaseCriterion & { label: string }>
  scenes: RehearsalScene[]
}
export type RehearsalSet = RehearsalSetSnapshot & {
  confirmed: string[]
  lastRun: RehearsalRunSummary | null
}
export type RehearsalSetSummary = Omit<RehearsalSet, 'scenes'> & {
  count: number
  origins: string[]
  angles: string[]
}
export type RehearsalSummary = {
  passed: number
  technical: number
  failed: number
  errors: number
  risk: number
  unverified: number
  pending: number
  questions: number
}
export type Verdict = 'pending' | 'failed' | 'passed' | 'risk' | 'unverified'
export type ReviewField = z.infer<typeof reviewField>
export type CheckValue = number[] | number | string
export const rehearsalReview = z
  .strictObject({
    requestId: z.uuid(),
    version: z.int().nonnegative(),
    sceneId,
    eventId: sceneId,
    field: reviewField,
    decision: z.enum(['accept', 'reject', 'defer']),
    expected: z
      .union([
        z.array(z.int().positive().max(2147483647)).max(100),
        z.int().nonnegative(),
        z
          .string()
          .trim()
          .min(1)
          .max(120)
          .regex(/^[^\0]*$/),
      ])
      .optional(),
  })
  .refine(
    ({ expected, field, decision }) =>
      expected === undefined ||
      (decision === 'reject' &&
        (field === 'couponsFen'
          ? Array.isArray(expected)
          : field === 'reason'
            ? typeof expected === 'string'
            : typeof expected === 'number' && (field !== 'sms' || expected <= 100))),
  )
export type ReviewInput = z.infer<typeof rehearsalReview>
export type ReviewRecord = ReviewInput & { author: string; at: string; actual: CheckValue }
type CaseCriterion = Pick<ReviewRecord, 'sceneId' | 'eventId' | 'field' | 'expected'>

type Delivery = Pick<Expectation, 'couponsFen' | 'points' | 'sms'>
export function sameDelivery(a: Delivery, b: Delivery) {
  return (
    !!a.couponsFen.length === !!b.couponsFen.length &&
    !!a.points === !!b.points &&
    !!a.sms === !!b.sms
  )
}

// A coupon can be uncertain while the flow always takes the same exit.
export function hasFixedExit(scene: RehearsalScene, eventId: string) {
  return scene.uncertainFields?.some((f) => f.eventId === eventId && f.fixedExit)
}

// The preview and the simulator apply the same confirmed fields without changing the saved case.
export function caseExpectations(scene: RehearsalScene, criteria: CaseCriterion[] = []) {
  const { expected } = scene.sample
  if (scene.expectationSource !== 'ai' || !criteria.length) return expected
  return expected?.map((item) => {
    const value = { ...item }
    for (const row of criteria) {
      if (
        row.sceneId === scene.id &&
        row.eventId === item.eventId &&
        row.expected !== undefined
      ) {
        Object.assign(value, { [row.field]: row.expected })
        if (row.field === 'reason') delete value.endNodeId
      }
    }
    // An operator changing whether a benefit is due can also change the exit.
    if (
      item.endNodeId &&
      (item.reason !== value.reason ||
        (!sameDelivery(item, value) && !hasFixedExit(scene, item.eventId)))
    ) {
      delete value.endNodeId
      if (item.reason === value.reason) delete value.reason
    }
    return value
  })
}

export function reviewFieldsFor({ nodes }: WorkflowDefinition): ReviewField[] {
  const fields: ReviewField[] = []
  if (nodes.some((n) => n.type === 'coupon')) fields.push('couponsFen')
  if (nodes.some((n) => n.type === 'points')) fields.push('points')
  if (nodes.some((n) => n.type === 'sms')) fields.push('sms')
  return fields.length ? fields : ['reason']
}

export function checkText(field: ReviewField, value: CheckValue) {
  if (Array.isArray(value))
    return value.length ? value.map((n) => n / 100 + ' 元券').join('、') : '不发券'
  if (field === 'points') return value + ' 积分'
  if (field === 'sms') return value + ' 条短信'
  return String(value)
}
export type RehearsalCheck = {
  decision?: ReviewInput['decision']
  carried?: boolean
  eventId: string
  nodeId: string
  kind: 'objective' | 'expectation' | 'question'
  status: Exclude<Verdict, 'pending'>
  message: string
  field?: ReviewField
  actual?: CheckValue
  wanted?: CheckValue
}
// A disputed delivery and its predicted exit are one question. Independent
// differences (including a wrong exit with identical delivery) remain visible.
export function checksDifference(
  check: RehearsalCheck,
  field: string,
  wanted: Expectation | undefined,
  scene: RehearsalScene,
) {
  if (check.field === field) return true
  return (
    field === 'reason' &&
    !!wanted?.endNodeId &&
    !hasFixedExit(scene, check.eventId) &&
    check.kind === 'question' &&
    !!check.field &&
    check.actual !== undefined &&
    !sameDelivery(wanted, { ...wanted, [check.field]: check.actual })
  )
}

export type RehearsalRunSummary = {
  summary?: RehearsalSummary | null
  id: string
  workflowId: string
  setVersionId: string
  name: string
  version: number
  createdAt: string
  scope: 'full' | 'partial' | 'debug'
  done: boolean
  completed: number
  total: number
  failed: number
  different: number
  observed: number
}
export type RehearsalResult = {
  baseline?: {
    id: string
    input: 'added' | 'edited' | 'same'
    failed?: boolean
    basis?: string[]
  }
  criteria?: ReviewRecord[]
  comparison?: 'fixed' | 'newFailure' | 'stillFailed' | 'edited' | 'added' | 'changed' | 'same'
  checks?: RehearsalCheck[]
  verdict?: Verdict
  sceneId: string
  state: SimulationState
  assertions: AssertionResult[] | null
  status: 'pending' | 'passed' | 'different' | 'failed' | 'observed'
  error?: string
}
export type RehearsalRun = RehearsalRunSummary & {
  reviews?: ReviewRecord[]
  priorFullId: string | null
  set: RehearsalSetSnapshot
  definitionSnapshot: WorkflowDefinition
  sceneIds: string[]
  results: RehearsalResult[]
}

export function rehearsalBranches(run: Pick<RehearsalRun, 'definitionSnapshot' | 'results'>) {
  const steps = run.results.flatMap((r) =>
    r.state.steps.filter((s) => s.type === 'condition' && !s.error),
  )
  return run.definitionSnapshot.nodes.flatMap((node) =>
    node.type === 'condition'
      ? (['yes', 'no'] as const).map((port) => ({
          nodeId: node.id,
          port,
          hits: steps.filter((s) => s.nodeId === node.id && s.port === port).length,
          target: run.definitionSnapshot.edges.find(
            (e) => e.source === node.id && e.sourcePort === port,
          )?.target,
        }))
      : [],
  )
}
