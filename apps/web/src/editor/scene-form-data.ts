import {
  rehearsalScene,
  hasFixedExit,
  sameDelivery,
  sameCouponAmounts,
  reviewField,
  type Expectation,
  type RehearsalScene,
  type SimulationEvent,
  type SimulationExample,
  type WorkflowDefinition,
} from '@flowpilot/contracts'

type State = SimulationExample['initialState']
type Action = NonNullable<Expectation['actions']>[number]

export const eventNames = {
  'order.paid': '订单支付',
  'user.registered': '用户注册',
  'user.login': '登录',
  manual: '手动触发',
}

export function triggerEvent(definition: WorkflowDefinition): SimulationEvent['type'] {
  if (definition.nodes.some((n) => n.type === 'register')) return 'user.registered'
  if (definition.nodes.some((n) => n.type === 'paid')) return 'order.paid'
  return 'manual'
}

export function nextId(prefix: string, used: string[]) {
  let i = 1
  while (used.includes(prefix + i)) i++
  return prefix + i
}

// Keep the original user key for references while the displayed identifier is being edited.
export function userRow(u: State['users'][number]) {
  return {
    key: u.userId,
    userId: u.userId,
    name: u.name ?? '',
    membership: u.isMember ? 'member' : 'guest',
    level: String(u.level ?? ''),
    points: String(u.points ?? ''),
    registeredAt: u.registeredAt ?? '',
    lastLogin: u.lastLogin ?? '',
  }
}

export function orderRow(o: NonNullable<State['orders']>[number]) {
  return {
    user: o.userId,
    orderId: o.orderId,
    amount: String(o.paidAmountFen / 100),
    occurredAt: o.occurredAt,
  }
}

export function eventRow(e: SimulationEvent, expected?: Expectation) {
  return {
    user: e.userId,
    type: e.type,
    eventId: e.eventId,
    occurredAt: e.occurredAt,
    orderId: e.type === 'order.paid' ? e.orderId : '',
    amount: e.type === 'order.paid' ? String(e.paidAmountFen / 100) : '0',
    check: !!expected,
    coupons: expected?.couponsFen.map((n) => n / 100).join('，') ?? '',
    points: String(expected?.points ?? 0),
    entries: String(expected?.pointEntries ?? ''),
    sms: String(expected?.sms ?? 0),
    reason: expected?.reason ?? '',
    path: expected?.path,
    actions: expected?.actions?.map((a) => ({ kind: a.kind, at: a.at ?? '' })) ?? [],
  }
}

export function newEvent(
  type: SimulationEvent['type'],
  userId: string,
  occurredAt: string,
  events: EventRow[],
  orders: OrderRow[],
) {
  const eventId = nextId(
    'E',
    events.map((e) => e.eventId),
  )
  const orderId = nextId(
    'O',
    [...events, ...orders].map((o) => o.orderId),
  )
  return { ...eventRow({ type: 'manual', userId, occurredAt, eventId }), type, orderId }
}

export function sceneDraft(trigger: SimulationEvent['type'], initial?: RehearsalScene) {
  const sample = initial?.sample
  const state = sample?.initialState
  const startAt = state?.startAt ?? new Date(Math.floor(Date.now() / 1000) * 1000).toISOString()
  const users = state?.users.map(userRow) ?? [userRow({ userId: 'U1', isMember: true })]
  const orders = state?.orders?.map(orderRow) ?? []
  const events = sample
    ? [...sample.events]
        .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))
        .map((e) =>
          eventRow(
            e,
            sample.expected?.find((x) => x.eventId === e.eventId),
          ),
        )
    : [newEvent(trigger, users[0]!.key, startAt, [], [])]
  return {
    name: initial?.name ?? '',
    purpose: initial?.purpose ?? '',
    angles: initial?.angles.join('，') ?? '',
    stock: String(state?.openingStock ?? 10),
    startAt,
    users,
    orders,
    events,
  }
}

export type EventRow = ReturnType<typeof eventRow>
type OrderRow = ReturnType<typeof orderRow>
type Draft = ReturnType<typeof sceneDraft>

export class FieldError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message)
  }
}

function amount(field: string, raw: string) {
  const value = Math.round(Number(raw) * 100)
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw.trim()) || value > 2147483647)
    throw new FieldError(field, '金额请填 0 至 21474836.47 元，最多保留两位小数。')
  return value
}

function count(field: string, raw: string, max: number) {
  if (!/^\d+$/.test(raw.trim()) || Number(raw) > max)
    throw new FieldError(field, '请填写 0 至 ' + max + ' 之间的整数。')
  return Number(raw)
}

function unique(field: string, id: string, used: Set<string>) {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id))
    throw new FieldError(field, '编号需填 1 至 80 个字母、数字、下划线或短横线。')
  if (used.has(id)) throw new FieldError(field, '编号重复，请更换。')
  used.add(id)
  return id
}

function time(field: string, value: string) {
  const at = Date.parse(value)
  if (!Number.isFinite(at)) throw new FieldError(field, '请填写完整的北京时间。')
  return at
}

function rewards(row: EventRow, key: string, event: SimulationEvent): Expectation {
  const couponsFen = row.coupons.trim()
    ? row.coupons.split(/[,，]/).map((s) => amount(key + 'coupons', s))
    : []
  if (couponsFen.length > 100) throw new FieldError(key + 'coupons', '每笔最多 100 张券。')
  const points = count(key + 'points', row.points, Number.MAX_SAFE_INTEGER)
  const pointEntries = row.entries.trim() ? count(key + 'entries', row.entries, 100) : undefined
  const sms = count(key + 'sms', row.sms, 100)
  if (pointEntries !== undefined && (!!points !== !!pointEntries || pointEntries > points))
    throw new FieldError(key + 'entries', '请核对积分和入账次数，每次至少入账 1 分。')
  let last = Date.parse(event.occurredAt)
  const actions: Action[] = row.actions.map(({ kind, at }, i) => {
    if (!at) return { kind }
    const field = key + 'action' + i + '.at'
    const current = time(field, at)
    if (current < last) throw new FieldError(field, '动作时刻不能早于事件或上一动作。')
    last = current
    return { kind, at }
  })
  if (actions.length) {
    const n = (kind: Action['kind']) => actions.filter((a) => a.kind === kind).length
    if (
      n('coupon') !== couponsFen.length ||
      n('sms') !== sms ||
      (pointEntries === undefined
        ? !!n('points') !== !!points || n('points') > points
        : n('points') !== pointEntries)
    )
      throw new FieldError(
        key + 'action0.kind',
        '请按顺序列出全部成功动作，数量应与预期奖励一致。',
      )
  }
  return {
    eventId: event.eventId,
    userId: event.userId,
    orderId: event.type === 'order.paid' ? event.orderId : undefined,
    couponsFen,
    points,
    sms,
    pointEntries,
    reason: row.reason.trim() || undefined,
    path: row.path,
    actions: actions.length ? actions : undefined,
  }
}

export function remainingUncertainties(
  scene: RehearsalScene,
  expected: Expectation[],
  edits: NonNullable<RehearsalScene['editedFields']>,
) {
  return scene.uncertainFields?.flatMap((entry) => {
    const { eventId, field } = entry
    const item = expected.find((e) => e.eventId === eventId)
    if (!item || edits.some((e) => e.eventId === eventId && e.field === field)) return []
    // Changing whether a reward is due can retire an associated predicted exit.
    if (
      !item.endNodeId &&
      field === 'reason' &&
      scene.sample.expected?.find((e) => e.eventId === eventId)?.endNodeId
    )
      return []
    return [entry.fixedExit && !item.endNodeId ? { eventId, field } : entry]
  })
}

// Compare parsed outcomes, not input or display text. Editing another order
// must never answer a pending business question on the operator's behalf.
function retainSuggestions(initial: RehearsalScene | undefined, expected: Expectation[]) {
  const editedFields: NonNullable<RehearsalScene['editedFields']> = []
  let risk: RehearsalScene['risk']
  for (const value of expected) {
    const prior = initial?.sample.expected?.find((item) => item.eventId === value.eventId)
    if (!prior) {
      if (initial?.expectationSource === 'ai')
        for (const field of reviewField.options)
          editedFields.push({ eventId: value.eventId, field })
      continue
    }
    if (prior.endNodeId && prior.reason === value.reason) {
      if (sameDelivery(prior, value) || (initial && hasFixedExit(initial, value.eventId)))
        value.endNodeId = prior.endNodeId
      else delete value.reason
    }
    if (initial?.expectationSource !== 'ai') continue
    const unchanged = {
      couponsFen: sameCouponAmounts(prior.couponsFen, value.couponsFen),
      points: prior.points === value.points,
      sms: prior.sms === value.sms,
      reason: prior.reason === value.reason,
    }
    for (const field of reviewField.options) {
      if (
        !unchanged[field] ||
        initial.editedFields?.some((e) => e.eventId === value.eventId && e.field === field)
      )
        editedFields.push({ eventId: value.eventId, field })
    }
    if (initial.risk?.eventId === value.eventId && unchanged[initial.risk.field])
      risk = initial.risk
  }
  const suggested =
    initial?.expectationSource === 'ai' &&
    editedFields.length < expected.length * reviewField.options.length
  return {
    expectationSource: suggested ? 'ai' : undefined,
    uncertainFields: suggested
      ? remainingUncertainties(initial, expected, editedFields)
      : undefined,
    editedFields: suggested && editedFields.length ? editedFields : undefined,
    risk,
    question: risk || !initial?.expectationSource ? initial?.question : undefined,
  }
}

export function readScene(
  draft: Draft,
  trigger: SimulationEvent['type'],
  initial?: RehearsalScene,
): RehearsalScene {
  const { name, purpose, startAt } = draft
  if (!name.trim()) throw new FieldError('name', '请填写场景名称。')
  if (!purpose.trim()) throw new FieldError('purpose', '请填写检查目的。')
  const angles = draft.angles
    .split(/[，,]/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (angles.length > 20 || angles.some((s) => s.length > 40))
    throw new FieldError('angles', '检查角度最多 20 项，每项最多 40 字。')
  const start = time('startAt', startAt)
  const openingStock = count('stock', draft.stock, 1000000)
  const userIds = new Set<string>()
  const users = draft.users.map((u, i) => {
    const key = 'user' + i + '.'
    for (const field of ['registeredAt', 'lastLogin'] as const)
      if (u[field] && time(key + field, u[field]) > start)
        throw new FieldError(key + field, '初始用户时间不能晚于起点。')
    return {
      userId: unique(key + 'userId', u.userId, userIds),
      name: u.name.trim() || undefined,
      isMember: u.membership === 'member',
      level: u.level.trim() ? count(key + 'level', u.level, 100) : undefined,
      points: u.points.trim() ? count(key + 'points', u.points, 2147483647) : undefined,
      registeredAt: u.registeredAt || undefined,
      lastLogin: u.lastLogin || undefined,
    }
  })
  const user = (key: string) => draft.users.find((u) => u.key === key)!.userId
  const orderIds = new Set<string>()
  const payment = (o: OrderRow, key: string) => ({
    orderId: unique(key + 'orderId', o.orderId, orderIds),
    paidAmountFen: amount(key + 'amount', o.amount),
  })
  const orders = draft.orders.map((order, i) => {
    const key = 'order' + i + '.'
    const { occurredAt } = order
    if (time(key + 'occurredAt', occurredAt) > start)
      throw new FieldError(key + 'occurredAt', '历史订单不能晚于起点。')
    return { ...payment(order, key), userId: user(order.user), occurredAt }
  })
  const eventIds = new Set<string>()
  const expected: Expectation[] = []
  const checked = draft.events.some((e) => e.type === trigger && e.check)
  let previous = start
  const events = draft.events.map((row, i) => {
    const key = 'event' + i + '.'
    const { type, occurredAt } = row
    const at = time(key + 'occurredAt', occurredAt)
    if (at < start) throw new FieldError(key + 'occurredAt', '事件不能早于起点。')
    if (at < previous) throw new FieldError(key + 'occurredAt', '请按发生时间依次填写事件。')
    previous = at
    const identity = {
      eventId: unique(key + 'eventId', row.eventId, eventIds),
      userId: user(row.user),
      occurredAt,
    }
    const event: SimulationEvent =
      type === 'order.paid'
        ? { ...identity, type, ...payment(row, key) }
        : { ...identity, type }
    if (checked && type === trigger) {
      if (!row.check)
        throw new FieldError(
          key + 'check',
          '请补齐每笔触发事件的预期，或全部取消预期，在预演后核对结果。',
        )
      expected.push(rewards(row, key, event))
    }
    return event
  })
  if (!events.some((e) => e.type === trigger))
    throw new FieldError(
      'event0.type',
      '请至少添加一笔与当前流程匹配的' + eventNames[trigger] + '事件。',
    )
  const origin = initial?.origin ?? '手工'
  const parsed = rehearsalScene.safeParse({
    id: initial?.id ?? crypto.randomUUID(),
    targetNodeId: initial?.targetNodeId,
    check: initial?.check,
    ...retainSuggestions(initial, expected),
    name,
    purpose,
    angles,
    origin:
      !initial || origin.endsWith('人工调整') ? origin : origin.slice(0, 113) + ' · 人工调整',
    sample: {
      name,
      events,
      expected: expected.length ? expected : undefined,
      initialState: {
        startAt,
        openingStock,
        users,
        orders: orders.length ? orders : undefined,
      },
    },
  })
  if (!parsed.success) throw new FieldError('name', '请核对场景内容及编号。')
  return parsed.data
}
