import { z } from 'zod'
import { localScenePlan, sceneDay } from './preflight-local'
import { rehearsalScene, type RehearsalScene } from './rehearsal'
import type { WorkflowDefinition } from './workflow/schema'

export const sceneRequest = z
  .strictObject({
    count: z.int().min(1).max(20),
    angles: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(40)
          .regex(/^[^\0]+$/),
      )
      .min(1)
      .max(20),
    focus: z
      .string()
      .trim()
      .max(500)
      .regex(/^[^\0]*$/),
    mode: z.enum(['new', 'append', 'replace']),
  })
  .refine((r) => r.mode !== 'replace' || r.count === 1)
export type SceneRequest = z.infer<typeof sceneRequest>

const directions: [RegExp, string][] = [
  [/跨日|限领|重复领|复购|次日|第二天|同日/, '重复领取'],
  [/金额|实付|满额|门槛|差一分/, '金额边界'],
  [/库存|最后一张/, '库存不足'],
  [/资格|身份|非会员/, '参与资格'],
  [/到期|时间|等待|时点/, '时间边界'],
  [/分层|等级/, '等级边界'],
  [/返回|回访|召回/, '召回状态'],
  [/先后|顺序/, '动作顺序'],
  [/正常|达标/, '正常达标'],
]
const matchingAngles = (hint: string) =>
  directions.filter(([re]) => re.test(hint)).map(([, angle]) => angle)

function fallbackAngles({ nodes }: WorkflowDefinition) {
  const types = new Set(nodes.map((n) => n.type))
  const angles = ['正常达标']
  if (types.has('user')) angles.push('参与资格', '等级边界')
  if (types.has('paid')) angles.push('金额边界')
  if (types.has('coupon')) angles.push('重复领取', '库存不足')
  if (types.has('condition')) angles.push('分支互斥')
  if (types.has('delay') || types.has('until')) angles.push('时间边界', '动作时刻')
  if (types.has('points') || types.has('sms')) angles.push('动作顺序')
  return angles
}

export function recommendScenes(
  brief: string,
  definition: WorkflowDefinition,
  risks: string[] = [],
): {
  angles: string[]
  count: number
  remaining: number
  question?: string
  incompatible?: boolean
} {
  const plan = localScenePlan(brief, definition)
  const angles =
    'question' in plan
      ? fallbackAngles(definition)
      : [...new Set(plan.scenes.flatMap((s) => s.angles))]
  const priority = risks
    .flatMap((r) => [r, ...matchingAngles(r)])
    .filter((a) => angles.includes(a))
  const total = 'question' in plan ? angles.length : plan.count
  return {
    angles: [...new Set([...priority, ...angles])],
    count: Math.min(20, total),
    remaining: Math.max(0, total - 20),
    ...('question' in plan ? plan : {}),
  }
}

// Compare the behaviour being tested, ignoring wording, fictitious names and identifiers.
// Keep order for simultaneous events, and preserve identity across visits in the same scene.
function businessKey({ sample }: RehearsalScene) {
  const { users, orders, openingStock, startAt } = sample.initialState
  const aliases = new Map<string, number>()
  function identity(id: string) {
    if (!aliases.has(id)) aliases.set(id, aliases.size)
    return aliases.get(id)!
  }
  const events = sample.events.map((e) => {
    const wanted = sample.expected?.find((x) => x.eventId === e.eventId)
    return [
      identity(e.userId),
      e.type,
      Date.parse(e.occurredAt),
      e.type === 'order.paid' ? e.paidAmountFen : null,
      wanted && [
        wanted.couponsFen,
        wanted.points,
        wanted.pointEntries ?? (wanted.points ? null : 0),
        wanted.sms,
        wanted.reason,
        wanted.path,
        wanted.actions?.map((a) => [a.kind, a.at && Date.parse(a.at)]),
      ],
    ]
  })
  const history =
    orders?.map((o) => [identity(o.userId), o.paidAmountFen, Date.parse(o.occurredAt)]) ?? []
  const profiles = users
    .map(
      (u) =>
        [
          identity(u.userId),
          u.isMember,
          u.level ?? 0,
          u.points ?? 0,
          Date.parse(u.registeredAt ?? startAt),
          Date.parse(u.lastLogin ?? startAt),
        ] as const,
    )
    .sort((a, b) => a[0] - b[0])
  return JSON.stringify([Date.parse(startAt), openingStock, profiles, history, events])
}

const sameDay = /同日|同一天|当天/
const nextDay = /跨日|次日|第二天|隔天/

function missingDirections(scenes: RehearsalScene[], request: SceneRequest) {
  const missing = request.angles.filter((a) => !scenes.some((s) => s.angles.includes(a)))
  const focus = request.focus.replace(/\s/g, '')
  if (!request.angles.includes('重复领取') || (!sameDay.test(focus) && !nextDay.test(focus)))
    return missing
  // Determine coverage from the orders themselves, including model responses and renamed scenes.
  const tested = new Set<string>()
  for (const { sample } of scenes) {
    const visits = new Map<string, Set<string>>()
    for (const event of sample.events) {
      if (event.type !== 'order.paid') continue
      const day = sceneDay(event.occurredAt)
      const days = visits.get(event.userId) ?? new Set<string>()
      if (days.has(day)) tested.add('同日复购')
      days.add(day)
      if (days.size > 1) tested.add('跨日复购')
      visits.set(event.userId, days)
    }
  }
  if (sameDay.test(focus) && !tested.has('同日复购')) missing.push('同日复购')
  if (nextDay.test(focus) && !tested.has('跨日复购')) missing.push('跨日复购')
  return missing
}

export function mergeScenes(
  candidates: RehearsalScene[],
  request: SceneRequest,
  existing: RehearsalScene[] = [],
  replaceId?: string,
) {
  if (!sceneRequest.safeParse(request).success)
    throw Error('请选择 1 至 20 个场景和检查角度。单条替换只能生成 1 个，重点最多 500 字。')
  const { mode, count } = request
  if (mode === 'append' && existing.length + count > 50)
    throw Error('一组最多 50 个场景，请减少追加数量或另建一组。')
  if (mode === 'replace' && !existing.some((s) => s.id === replaceId))
    throw Error('待替换场景已变化，请重新选择。')
  const preserved =
    mode === 'new' ? [] : existing.filter((s) => mode !== 'replace' || s.id !== replaceId)
  const seen = new Set(preserved.map(businessKey))
  const ids = new Set(preserved.map((s) => s.id))
  const scenes: RehearsalScene[] = []
  for (const candidate of candidates) {
    const scene = rehearsalScene.parse(candidate)
    const key = businessKey(scene)
    if (seen.has(key)) continue
    seen.add(key)
    if (mode === 'replace') scene.id = replaceId!
    if (ids.has(scene.id)) {
      let i = 1
      while (ids.has('added-' + i)) i++
      scene.id = 'added-' + i
    }
    ids.add(scene.id)
    scenes.push(scene)
    if (scenes.length === count) break
  }
  const missing = missingDirections(scenes, request)
  let notice =
    scenes.length < count
      ? '生成 ' +
        scenes.length +
        ' 个，另 ' +
        (count - scenes.length) +
        ' 个未生成。去重后没有更多有依据的场景。'
      : ''
  const skipped = missing.filter((a) => a === '同日复购' || a === '跨日复购')
  if (skipped.length)
    notice += skipped.join('、') + '方向未新增场景，请核对已有场景或调整检查重点。'
  return { scenes, missing, notice }
}

function selected(scenes: RehearsalScene[], request: SceneRequest) {
  const { angles } = request
  const focus = request.focus.replace(/\s/g, '').replace(/1秒/g, '一秒')
  const preferred = matchingAngles(focus)
  const rank = (s: RehearsalScene) => {
    if (
      (sameDay.test(focus) && s.id === 'same-day') ||
      (nextDay.test(focus) && s.id === 'next-day')
    )
      return -3
    if (focus.includes(s.name.replace(/\s/g, ''))) return -2
    if (s.angles.some((a) => preferred.includes(a))) return -1
    return 0
  }
  const eligible = scenes.filter((s) => s.angles.some((a) => angles.includes(a)))
  // With a small budget, cover a different selected angle before repeating one.
  if (request.count < eligible.length) {
    const direction = (s: RehearsalScene) => angles.findIndex((a) => s.angles.includes(a))
    const priority = (s: RehearsalScene) => s.name === '恰好满额' || s.name === '到期同刻支付'
    const ordered = [...eligible].sort(
      (a, b) => direction(a) - direction(b) || Number(priority(b)) - Number(priority(a)),
    )
    const covered = new Set<string>()
    const first = new Set(
      ordered.filter((s) => {
        if (s.angles.every((a) => !angles.includes(a) || covered.has(a))) return false
        for (const a of s.angles) covered.add(a)
        return true
      }),
    )
    if (request.count <= first.size)
      return ordered.sort(
        (a, b) => rank(a) - rank(b) || Number(first.has(b)) - Number(first.has(a)),
      )
  }
  return eligible.sort((a, b) => rank(a) - rank(b))
}

export function generateScenes(
  brief: string,
  definition: WorkflowDefinition,
  request: SceneRequest,
  existing: RehearsalScene[] = [],
  replaceId?: string,
) {
  const plan = localScenePlan(brief, definition)
  if ('question' in plan) throw Error(plan.question)
  return mergeScenes(selected(plan.scenes, request), request, existing, replaceId)
}

export function previewSceneGaps(
  brief: string,
  definition: WorkflowDefinition,
  request: SceneRequest,
) {
  if (!sceneRequest.safeParse(request).success) return []
  const plan = localScenePlan(brief, definition)
  if ('question' in plan) return request.angles.slice(request.count)
  const proposed = selected(plan.scenes, request).slice(0, request.count)
  return missingDirections(proposed, request)
}
