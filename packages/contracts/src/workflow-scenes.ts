import { z } from 'zod'
import type { WorkflowDefinition, Condition } from './workflow/schema'

export const defaultRehearsalCount = 10
export const scenarioDescriptionMin = 2
export const scenarioDescriptionLimit = 300
export const focusedSceneOrigin = 'AI · 指定场景 · '

export const workflowSceneRequest = z
  .strictObject({
    version: z.literal(3),
    requestId: z.uuid(),
    mode: z.enum(['new', 'replace', 'append']),
    // Existing v3 clients may still provide a smaller or larger batch.
    count: z.int().min(1).max(20).default(defaultRehearsalCount),
    scenarioDescription: z
      .string()
      .max(scenarioDescriptionLimit)
      .regex(/^[^\0]*$/)
      .trim()
      .refine((value) => !value || value.length >= scenarioDescriptionMin)
      .transform((value) => value || undefined)
      .optional(),
    setVersionId: z.uuid().optional(),
    targetId: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,80}$/)
      .optional(),
    priorityNodeIds: z.array(z.string().min(1).max(64)).max(100).optional(),
    priorityAngles: z.array(z.string().min(1).max(40)).max(20).optional(),
  })
  .refine(
    (r) =>
      (r.mode === 'new') === !r.setVersionId &&
      (r.mode === 'replace') === !!r.targetId &&
      (r.mode !== 'replace' || r.count === 1),
  )

export type WorkflowSceneRequest = z.infer<typeof workflowSceneRequest>
export type GenerationStats = {
  requested: number
  duplicates: number
  invalid: number
  missing: string[]
  batches: number
  notice: string
}

export function comparisons(group: Condition): import('./workflow/schema').Comparison[] {
  return group.rules.flatMap((r) => ('logic' in r ? comparisons(r) : [r]))
}

// Separate actions on mutually exclusive branches cannot be sequenced.
function sequentialActions({ nodes, edges }: WorkflowDefinition) {
  const actions = new Set(
    nodes.filter((n) => ['points', 'coupon', 'sms'].includes(n.type)).map((n) => n.id),
  )
  const visited = new Set(actions)
  for (const source of visited) {
    for (const edge of edges) {
      if (edge.source !== source) continue
      if (actions.has(edge.target)) return true
      visited.add(edge.target)
    }
  }
  return false
}

export function workflowAngles(definition: WorkflowDefinition): string[] {
  const { nodes } = definition
  const types = new Set(nodes.map((n) => n.type))
  const fields = new Set(
    nodes.flatMap((n) =>
      n.type === 'condition'
        ? comparisons(n.config.when).map((r) => r.field.split('.')[1])
        : [],
    ),
  )
  const directions = new Set<string>()
  if (fields.has('paidAmountFen') || fields.has('totalFen')) directions.add('金额边界')
  if (fields.has('inactiveDays')) directions.add('未登录天数')
  if (fields.has('level')) directions.add('等级边界')
  if (types.has('delay') || types.has('until')) {
    directions.add('时间边界')
    if (fields.has('inactiveDays')) directions.add('回访状态')
    if (fields.has('hasPaid') || fields.has('count') || fields.has('totalFen'))
      directions.add('支付时点')
  }
  if (types.has('coupon')) {
    directions.add('重复领取')
    directions.add('库存不足')
  }
  if (fields.has('isMember')) directions.add('参与资格')
  if (sequentialActions(definition)) directions.add('动作顺序')
  if (types.has('condition')) directions.add('条件分支')
  directions.add('正常路径')
  return [...directions]
}
