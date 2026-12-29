import {
  caseExpectations,
  checksDifference,
  hasFixedExit,
  reviewFieldsFor,
  sameCouponAmounts,
} from '@flowpilot/contracts'
import { flowExpectations } from '@flowpilot/simulation-engine'
import type {
  RehearsalResult,
  RehearsalCheck,
  RehearsalScene,
  RehearsalSummary,
  ReviewField,
  CheckValue,
  WorkflowDefinition,
  Condition,
  Verdict,
} from '@flowpilot/contracts'

export function verdict(result: RehearsalResult): Verdict {
  const checks = result.checks ?? []
  if (result.status === 'pending') return 'pending'
  if (
    result.status === 'failed' ||
    // Raw comparisons stay frozen. A review can resolve one disputed difference.
    (result.status === 'different' && !checks.some((c) => c.kind === 'question')) ||
    checks.some((c) => c.status === 'failed')
  )
    return 'failed'
  if (checks.some((c) => c.status === 'risk')) return 'risk'
  return !checks.length || checks.some((c) => c.status === 'unverified')
    ? 'unverified'
    : 'passed'
}
export function summarize(results: RehearsalResult[]): RehearsalSummary {
  const summary = {
    passed: 0,
    technical: 0,
    failed: 0,
    errors: 0,
    risk: 0,
    unverified: 0,
    pending: 0,
    questions: 0,
  }
  for (const result of results) {
    const value = verdict(result)
    summary[value]++
    if (value === 'passed' && result.checks?.every((c) => c.kind === 'objective'))
      summary.technical++
    if (result.status === 'failed') summary.errors++
    summary.questions += result.checks?.filter((c) => c.status === 'risk').length ?? 0
  }
  return summary
}

function strictBoundary({ rules }: Condition, values: Record<string, unknown>): boolean {
  return rules.some((r) =>
    'field' in r
      ? (r.operator === 'gt' || r.operator === 'lt') && values[r.field] === r.value
      : strictBoundary(r, values),
  )
}

// The source graph can flag an unreliable legacy suggestion. It never
// replaces the saved assertion or learns an answer from an execution.
export function checkScene(
  scene: RehearsalScene,
  definition: WorkflowDefinition,
  result: RehearsalResult,
  source: WorkflowDefinition = definition,
): RehearsalCheck[] {
  const { state, assertions } = result
  const { initialState, events } = scene.sample
  const suggested = scene.expectationSource === 'ai'
  const expected = caseExpectations(scene, result.criteria)
  const legacy =
    suggested && !scene.uncertainFields ? flowExpectations(source, scene.sample) : undefined
  const checks: RehearsalCheck[] = []
  const has = (type: string) => definition.nodes.some((n) => n.type === type)
  const issued = state.actions.filter((a) => a.kind === 'coupon' && a.outcome === '已发放')
  for (const job of state.jobs) {
    const { eventId } = job
    const event = events.find((e) => e.eventId === eventId)!
    const actions = state.actions.filter((a) => a.eventId === eventId)
    const steps = state.steps.filter((s) => s.eventId === eventId)
    const target = steps.find((s) => s.nodeId === scene.targetNodeId)
    const branch = steps
      .slice()
      .reverse()
      .find((s) => s.type === 'condition')
    const here = target?.nodeId ?? branch?.nodeId ?? steps.at(-1)?.nodeId ?? ''
    const evidence = (nodeId: string, ok: boolean, pass: string, fail: string) =>
      checks.push({
        kind: 'objective',
        eventId,
        nodeId,
        status: ok ? 'passed' : 'failed',
        message: ok ? pass : fail,
      })
    const missing = (message: string) =>
      checks.push({
        kind: 'objective',
        status: 'unverified',
        nodeId: scene.targetNodeId ?? here,
        eventId,
        message,
      })
    if (job.error || job.nodeId) continue
    const person = initialState.users.find((u) => u.userId === event.userId)!
    const deliveries = actions.filter((a) => a.kind !== 'coupon' || a.outcome === '已发放')
    if (deliveries.length) {
      const wrong = deliveries.find((a) => a.userId !== event.userId)
      evidence(
        (wrong ?? deliveries[0]!).nodeId,
        !wrong,
        '收件人与触发用户一致',
        '发放对象与触发用户不一致',
      )
    }
    for (const action of actions) {
      if (action.kind === 'coupon') {
        const remaining = state.inventory.find((s) => s.template === action.template)?.remaining
        const count = issued.filter(
          (a) => a.kind === 'coupon' && a.template === action.template,
        ).length
        evidence(
          action.nodeId,
          remaining === initialState.openingStock - count && count <= initialState.openingStock,
          '库存检查 · 起始 ' +
            initialState.openingStock +
            ' 张，成功发放 ' +
            count +
            ' 张，剩余 ' +
            remaining +
            ' 张',
          '发券流水与库存不符或超发',
        )
      }
      if (action.kind === 'points') {
        const delta =
          (state.users.find((u) => u.userId === event.userId)?.points ?? NaN) -
          (person.points ?? 0)
        const total = state.actions.reduce(
          (sum, a) => sum + (a.kind === 'points' && a.userId === event.userId ? a.points : 0),
          0,
        )
        evidence(
          action.nodeId,
          delta === total,
          '积分净变化与入账流水一致',
          '积分净变化与入账流水不一致',
        )
      }
    }
    for (const [i, s] of steps.entries()) {
      const node = definition.nodes.find((n) => n.id === s.nodeId)!
      if (node.type !== 'delay' && node.type !== 'until') continue
      const due =
        node.type === 'delay'
          ? s.at +
            node.config.duration *
              { seconds: 1000, minutes: 60000, hours: 3600000, days: 86400000 }[
                node.config.unit
              ]
          : Math.max(s.at, Date.parse(node.config.at))
      const next = steps[i + 1]
      if (!next) missing('没有等待后的执行证据')
      else
        evidence(
          s.nodeId,
          steps
            .slice(i + 1)
            .every(
              (step) =>
                step.at >= due && actions.every((a) => a.nodeId !== step.nodeId || a.at >= due),
            ),
          '等待后的步骤未提前执行',
          '在等待到期前执行了后续步骤',
        )
    }
    const assertion = assertions?.find((a) => a.eventId === eventId)
    const wanted = expected?.find((e) => e.eventId === eventId)
    const covered = (field: string) =>
      checks.some((c) => c.eventId === eventId && checksDifference(c, field, wanted, scene))
    const ask = (field: ReviewField, message: string, nodeId = here) => {
      if (scene.editedFields?.some((c) => c.eventId === eventId && c.field === field)) return
      if (checks.some((c) => c.eventId === eventId && c.field === field)) return
      const actual: CheckValue =
        field === 'couponsFen'
          ? deliveries.flatMap((a) => (a.kind === 'coupon' ? [a.amountFen] : []))
          : field === 'sms'
            ? deliveries.filter((a) => a.kind === 'sms').length
            : field === 'points'
              ? deliveries.reduce((n, a) => n + (a.kind === 'points' ? a.points : 0), 0)
              : (job.reason ?? '')
      const prior = result.criteria?.find((c) => c.eventId === eventId && c.field === field)
      if (prior?.expected !== undefined) {
        // Generated cases already applied this answer in assess(). Preserve its
        // comparison rules, including order-independent coupon denominations.
        const ok = assertion
          ? !assertion.differences.some((d) => d.field === field)
          : JSON.stringify(actual) === JSON.stringify(prior.expected)
        checks.push({
          eventId,
          nodeId,
          kind: 'expectation',
          field,
          actual,
          wanted: prior.expected,
          carried: true,
          message: ok ? '与运营确认的预期一致' : '与运营确认的预期不符',
          status: ok ? 'passed' : 'failed',
        })
      } else
        checks.push({
          eventId,
          nodeId,
          kind: 'question',
          field,
          actual,
          message,
          status: 'risk',
        })
    }
    const boundary = steps.find((s) => {
      const node = definition.nodes.find((n) => n.id === s.nodeId)
      return node?.type === 'condition' && strictBoundary(node.config.when, s.variables)
    })
    if (!assertion || suggested) {
      for (const criterion of result.criteria ?? [])
        if (criterion.eventId === eventId) ask(criterion.field, '复测已确认的预期')
      if (suggested && scene.risk?.eventId === eventId && scene.question)
        ask(scene.risk.field, scene.question)
      if (suggested && wanted) {
        const projected = legacy?.get(eventId)
        const uncertain =
          scene.uncertainFields?.filter((f) => f.eventId === eventId).map((f) => f.field) ??
          projected?.uncertain ??
          (projected ? [] : reviewFieldsFor(source))
        const fields = projected ? reviewFieldsFor(source) : uncertain
        for (const field of fields) {
          if (field === 'reason') continue
          const differs =
            projected &&
            (field === 'couponsFen'
              ? !sameCouponAmounts(wanted.couponsFen, projected.couponsFen)
              : wanted[field] !== projected[field])
          if (!uncertain.includes(field) && !differs) continue
          if (field === 'couponsFen' && projected?.reason === '已领取') {
            ask(
              field,
              '按原流程的限领规则，该用户已领取。请确认本笔是否还应发券。',
              steps.find((s) => s.type === 'coupon')?.nodeId,
            )
          } else {
            const label = { couponsFen: '发券结果', points: '积分变动', sms: '短信条数' }[field]
            ask(
              field,
              (uncertain.includes(field)
                ? '流程无法确定这笔预期'
                : 'AI 建议与原流程规则不一致') +
                '，请确认' +
                label +
                '。',
            )
          }
        }
        const differentExit = projected?.endNodeId
          ? (wanted.endNodeId && projected.endNodeId !== wanted.endNodeId) ||
            (wanted.reason !== undefined &&
              projected.reason !== undefined &&
              wanted.reason !== projected.reason)
          : uncertain.includes('reason') ||
            (uncertain.length > 0 &&
              !hasFixedExit(scene, eventId) &&
              assertion?.differences.some((d) => d.field === 'reason'))
        if (differentExit && !covered('reason')) ask('reason', '请确认这笔事件的结束结果。')
      }
      // A new boundary or notification on the modified graph cannot
      // downgrade a discrepancy with a previously established expectation.
      const open = (field: ReviewField) =>
        !assertion?.differences.some((d) => d.field === field)
      if (boundary && has('coupon') && open('couponsFen'))
        ask('couponsFen', '恰好处在条件边界，本次发券结果符合预期吗？', boundary.nodeId)
      if (boundary && !has('coupon') && has('sms') && open('sms'))
        ask('sms', '恰好处在条件边界，本次提醒次数符合预期吗？', boundary.nodeId)
      const repeat = actions.find(
        (a) =>
          a.kind === 'coupon' &&
          a.outcome === '已发放' &&
          issued.some(
            (prev) =>
              prev.kind === 'coupon' &&
              prev.userId === a.userId &&
              prev.template === a.template &&
              state.actions.indexOf(prev) < state.actions.indexOf(a),
          ),
      )
      if (repeat && !assertion)
        ask('couponsFen', '同一用户再次领到同种券，符合预期吗？', repeat.nodeId)
      const notification = actions.find(
        (a, i) =>
          a.kind === 'sms' &&
          actions.slice(0, i).some((p) => p.kind === 'coupon' && p.outcome !== '已发放'),
      )
      if (notification && open('sms'))
        ask('sms', '发券被拦截后仍发送了短信，符合预期吗？', notification.nodeId)
      if (
        !assertion &&
        steps.some(
          (step, i) =>
            step.type === 'condition' &&
            Object.keys(step.variables).some((key) => {
              const index = steps.findIndex(
                (s) =>
                  s.nodeId === key.split('.')[0] && (s.type === 'user' || s.type === 'orders'),
              )
              return index >= 0 && steps.slice(index + 1, i).some((s) => s.wake)
            }),
        )
      )
        ask('reason', '等待后仍使用先前的查询结果，流程结局符合预期吗？')
    }
    if (assertion) {
      if (!assertion.differences.length)
        checks.push({
          eventId,
          nodeId: here,
          kind: 'expectation',
          status: 'passed',
          message: suggested ? '与用例预期一致' : '与独立预期一致',
        })
      for (const diff of assertion.differences) {
        // A disputed field is decided once, by the corresponding question or
        // carried answer. All unrelated deviations keep their own failure.
        if (covered(diff.field)) continue
        checks.push({
          eventId,
          nodeId: diff.nodeId,
          kind: 'expectation',
          status: 'failed',
          message: diff.message,
        })
      }
    }
    if (scene.targetNodeId && !target) {
      // For generated outcome cases a rejected path can be the expected result.
      if (!suggested || scene.check !== 'business') missing('未走到目标节点')
    } else if (target?.type === 'classify' || target?.type === 'copy')
      missing('AI 节点为模拟输出，无法验证真实分类或文案')
    else if (
      scene.check === 'stock' &&
      !actions.some((a) => a.kind === 'coupon' && (!target || a.nodeId === target.nodeId))
    )
      missing('没有目标发券记录')
    else if (
      scene.check === 'recipient' &&
      !deliveries.some((a) => !target || a.nodeId === target.nodeId)
    )
      missing('未产生可核对的收件记录')
    else if (
      scene.check === 'points' &&
      !actions.some((a) => a.kind === 'points' && (!target || a.nodeId === target.nodeId))
    )
      missing('未产生目标积分记录')
    else if (
      scene.check === 'timing' &&
      !steps.some(
        (s) =>
          (s.type === 'delay' || s.type === 'until') && (!target || target.nodeId === s.nodeId),
      )
    )
      missing('未经过目标等待节点')
    else if (!assertion && (!scene.check || scene.check === 'business')) {
      const fields = reviewFieldsFor(definition)
      if (!fields.includes('reason') && steps.some((s) => s.wake) && has('user'))
        fields.push('reason')
      for (const field of fields)
        ask(
          field,
          {
            couponsFen: '本次发券结果符合预期吗？',
            points: '本次积分变动符合预期吗？',
            sms: '本次短信发送次数符合预期吗？',
            reason: '本次结束原因符合预期吗？',
          }[field],
        )
    }
  }
  return checks
}
