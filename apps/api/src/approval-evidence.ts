import {
  caseExpectations,
  checkText,
  registry,
  reviewFieldsFor,
  type ApprovalScene,
  type Expectation,
  type RehearsalCheck,
  type RehearsalResult,
  type RehearsalScene,
  type ReviewField,
  type WorkflowDefinition,
} from '@flowpilot/contracts'
import { verdict } from './rehearsal-checks'

const labels = {
  couponsFen: '发券结果',
  points: '积分变动',
  sms: '短信条数',
  reason: '结束原因',
}
const actionLabels = { coupon: '发券', points: '积分入账', sms: '发送短信' }
const time = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'medium',
  timeZone: 'Asia/Shanghai',
})

// EngineError prefixes each reason with the node ID and configuration field.
function businessError(error: string) {
  return error
    .split('；')
    .map((problem) => problem.split(' · ').at(-1))
    .join('；')
}

// A question can contain the operator's private prompt. Publish the disputed field
// and the effective decision only, never the prompt or the review record.
function checkMessage(check: RehearsalCheck) {
  if (check.kind !== 'question') {
    if (check.message.startsWith('结束分支不符')) return '结束分支不符'
    return check.message
  }
  const field = check.field ? labels[check.field] : '业务结果'
  if (check.status === 'risk') return field + '待确认'
  if (check.decision === 'reject' && check.wanted === undefined)
    return field + '已确认不符合预期，未填写新预期'
  return field + (check.status === 'passed' ? '已确认符合预期' : '已确认不符合预期')
}

type Outcome = Partial<Pick<Expectation, ReviewField | 'pointEntries' | 'actions' | 'path'>>
function describe(outcome: Outcome, fields: Set<ReviewField>) {
  const lines: string[] = []
  for (const field of fields) {
    const value = outcome[field]
    if (value !== undefined) lines.push(checkText(field, value))
  }
  if (outcome.pointEntries !== undefined && (fields.has('points') || outcome.pointEntries))
    lines.push('积分入账 ' + outcome.pointEntries + ' 次')
  if (outcome.actions) {
    const actions = outcome.actions.map(
      (a) => actionLabels[a.kind] + (a.at ? ' ' + time.format(new Date(a.at)) : ''),
    )
    lines.push(actions.join(' → ') || '无发放或通知')
  }
  if (outcome.path) lines.push(outcome.path.map((type) => registry[type].label).join(' → '))
  return lines
}

// Freeze only business evidence. The full simulation contains customer and order
// identifiers, model inputs, messages, variables and other private run history.
export function freezeScenes(
  scenes: RehearsalScene[],
  results: RehearsalResult[],
  definition: WorkflowDefinition,
): ApprovalScene[] {
  const fields = reviewFieldsFor(definition)
  return results.map((result) => {
    const scene = scenes.find((s) => s.id === result.sceneId)!
    const { state, checks = [] } = result
    const status = result.verdict ?? verdict(result)
    if (status === 'pending') throw new Error('未完成的场景无法生成送审明细')
    const answers = checks.flatMap((c) =>
      c.field && c.wanted !== undefined
        ? [{ sceneId: scene.id, eventId: c.eventId, field: c.field, expected: c.wanted }]
        : [],
    )
    const expected = caseExpectations(scene, [...(result.criteria ?? []), ...answers])
    return {
      name: scene.name,
      verdict: status,
      technical: status === 'passed' && checks.every((c) => c.kind === 'objective'),
      ai: scene.expectationSource === 'ai',
      error: result.error && businessError(result.error),
      events: state.jobs.map(({ eventId, error, reason }) => {
        const event = scene.sample.events.find((e) => e.eventId === eventId)!
        const title =
          event.type === 'order.paid'
            ? '订单支付 · 实付 ' + event.paidAmountFen / 100 + ' 元'
            : event.type === 'user.registered'
              ? '用户注册'
              : '手动触发'
        const rows = checks.filter((c) => c.eventId === eventId)
        const target = expected?.find((e) => e.eventId === eventId)
        const wanted: Outcome = { ...target }
        const rejected = rows.filter((c) => c.decision === 'reject')
        for (const row of rejected) {
          if (row.field && row.wanted === undefined) delete wanted[row.field]
        }
        if (
          target?.endNodeId &&
          !wanted.reason &&
          !rejected.some((c) => c.field === 'reason')
        ) {
          const exit = definition.nodes.find((n) => n.id === target.endNodeId)
          if (exit?.type === 'end') wanted.reason = exit.config.reason
        }
        // Observations may have a confirmed field without a full assertion.
        if (!target)
          for (const row of rows)
            if (row.field && row.wanted !== undefined)
              Object.assign(wanted, { [row.field]: row.wanted })
        const actual = result.assertions?.find((a) => a.eventId === eventId)?.actual
        const actions = state.actions.filter((a) => a.eventId === eventId)
        const receipt: Outcome = actual ?? {
          couponsFen: actions.flatMap((a) =>
            a.kind === 'coupon' && a.outcome === '已发放' ? [a.amountFen] : [],
          ),
          points: actions.reduce((sum, a) => sum + (a.kind === 'points' ? a.points : 0), 0),
          sms: actions.filter((a) => a.kind === 'sms').length,
          reason,
        }
        const shown = new Set(fields)
        if (wanted.couponsFen?.length) shown.add('couponsFen')
        if (wanted.sms) shown.add('sms')
        if (wanted.points) shown.add('points')
        if (wanted.reason || reason) shown.add('reason')
        return {
          title: title + ' · ' + time.format(new Date(event.occurredAt)),
          expected: describe(wanted, shown),
          actual:
            error || !state.done
              ? []
              : describe(
                  {
                    ...receipt,
                    path: wanted.path && receipt.path,
                    pointEntries:
                      wanted.pointEntries === undefined ? undefined : receipt.pointEntries,
                  },
                  shown,
                ),
          checks: error
            ? [{ status: 'failed', message: businessError(error) }]
            : rows
                // A later rejection supersedes the original overall match, not independent checks.
                .filter(
                  (check) =>
                    !(
                      rejected.length &&
                      check.kind === 'expectation' &&
                      !check.field &&
                      check.status === 'passed'
                    ),
                )
                .map((check) => ({ status: check.status, message: checkMessage(check) })),
        }
      }),
    }
  })
}
