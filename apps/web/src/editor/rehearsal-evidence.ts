import {
  registry,
  caseExpectations,
  checkText,
  workflowAngles,
  recommendScenes,
  type RehearsalRun,
  type RehearsalResult,
  type RehearsalScene,
} from '@flowpilot/contracts'

type Evidence = '已验证' | '发现偏差' | '未验证' | '无法判断'
type Row = { label: string; status: Evidence; details: string; angle?: string }
const rowsByScene = (run: RehearsalRun) =>
  run.set.scenes.map((scene) => ({
    scene,
    result: run.results.find((r) => r.sceneId === scene.id),
  }))

// A proposed angle only identifies candidates. Check that the event and trace actually exercised it.
function observed(angle: string, scene: RehearsalScene, result: RehearsalResult) {
  const { initialState, events } = scene.sample
  const expected = caseExpectations(scene, result.criteria) ?? []
  const { steps, actions } = result.state
  const field = (key: string) =>
    steps.some(
      (s) =>
        s.type === 'condition' && Object.keys(s.variables).some((k) => k.endsWith('.' + key)),
    )
  const paid = events.filter((e) => e.type === 'order.paid')
  const has = (type: string) => steps.some((s) => s.type === type)
  switch (angle) {
    case '条件分支':
      return steps.some((s) => s.type === 'condition' && !s.error && !!s.port)
    case '未登录天数':
      return field('inactiveDays')
    case '回访状态':
      return (
        field('inactiveDays') &&
        steps.some((s, i) => s.wake && steps.slice(i + 1).some((next) => next.type === 'user'))
      )
    case '支付时点':
      return has('orders') || field('totalFen')
    case '正常路径':
      return has('end') && actions.some((a) => a.kind !== 'coupon' || a.outcome === '已发放')
    case '参与资格':
      return field('isMember')
    case '等级边界':
      return field('level') && initialState.users.some((u) => u.level !== undefined)
    case '金额边界':
      return (!!paid.length && field('paidAmountFen')) || field('totalFen')
    case '重复领取':
      return actions.some(
        (a, i) =>
          a.kind === 'coupon' &&
          actions
            .slice(0, i)
            .some(
              (b) => b.kind === 'coupon' && b.userId === a.userId && a.template === b.template,
            ),
      )
    case '库存不足':
      return actions.some((a) => a.kind === 'coupon' && a.outcome === '库存不足')
    case '分支互斥':
      return has('condition') && expected.some((e) => e.couponsFen.length > 0)
    case '动作顺序':
      return expected.some((e) => e.actions && e.actions.length > 1)
    case '组合权益':
      return (
        has('coupon') &&
        (expected.some((e) => e.actions && e.actions.length > 1) ||
          actions.some((a) => a.outcome === '库存不足'))
      )
    case '召回状态':
      return expected.some((e) => e.reason) && has('end')
    case '时间边界':
      return (
        steps.some((s) => s.wake !== undefined) ||
        (initialState.users.some((u) => u.lastLogin) && has('condition'))
      )
    case '动作时刻':
      if (mismatchFor(angle, result)) return true
      // An unrelated action cannot prove that the scheduled one occurred.
      return (
        expected.some((e) => e.actions?.some((a) => a.at)) &&
        expected.every((e) => {
          const receipt = result.assertions?.find((row) => row.eventId === e.eventId)?.actual
            .actions
          return (
            !e.actions ||
            e.actions.every(
              (a, i) => !a.at || (receipt?.[i]?.kind === a.kind && !!receipt[i]?.at),
            )
          )
        })
      )
    case '未支付提醒':
      return !paid.length && expected.some((e) => e.sms > 0) && has('sms')
    case '重复支付':
      return paid.length > 1 && has('delay')
    case '正常达标':
      return expected.some((e) => e.couponsFen.length || e.points || e.sms)
    default:
      return false
  }
}

function mismatchFor(angle: string, result: RehearsalResult) {
  const fields = new Set(result.assertions?.flatMap((a) => a.differences.map((d) => d.field)))
  const differs = (...keys: string[]) => keys.some((k) => fields.has(k))
  switch (angle) {
    case '动作时刻':
      return differs('at')
    case '动作顺序':
      return differs('actions')
    case '时间边界':
      return differs('at', 'points', 'sms', 'reason')
    case '召回状态':
      return differs('reason')
    case '未支付提醒':
      return differs('sms', 'at')
    case '重复支付':
      return differs('points', 'sms')
    case '组合权益':
      return differs('couponsFen', 'points', 'sms', 'actions', 'userId')
    case '库存不足':
    case '正常达标':
      return differs('couponsFen', 'points', 'sms', 'userId')
    default:
      return differs('couponsFen', 'userId')
  }
}

export function coverage(run: RehearsalRun): Row[] {
  const { definitionSnapshot: definition, set } = run
  const rows = rowsByScene(run)
  const angles = new Set([
    ...(run.summary
      ? workflowAngles(definition)
      : recommendScenes(set.brief, definition).angles),
    ...set.scenes.flatMap((s) => s.angles),
  ])
  const list: Row[] = []
  for (const angle of angles) {
    const proofs: string[] = []
    const missing: string[] = []
    let uncertain = false
    let mismatch = false
    for (const { scene, result } of rows) {
      if (!scene.angles.includes(angle)) continue
      if (!result || result.status === 'pending') missing.push(scene.name + '未运行完成')
      else if (run.summary && !result.assertions?.length && result.status !== 'failed') {
        const checks = (result.checks ?? []).filter((c) => {
          const type = definition.nodes.find((n) => n.id === c.nodeId)?.type
          if (angle === '库存不足')
            return (
              c.field === 'couponsFen' ||
              (c.kind === 'objective' && type === 'coupon' && /库存/.test(c.message))
            )
          if (angle === '重复领取') return c.field === 'couponsFen'
          if (angle === '回访状态') return c.field === 'reason'
          if (angle === '时间边界') return type === 'delay' || type === 'until' || !!c.field
          return c.kind !== 'objective' || angle === '正常路径'
        })
        const confirmed = checks.filter((c) => c.status === 'passed' && c.kind !== 'objective')
        const label =
          scene.name +
          '（' +
          (confirmed.length
            ? confirmed
                .map((c) =>
                  c.field && c.wanted !== undefined ? checkText(c.field, c.wanted) : c.message,
                )
                .join('、')
            : '仅执行检查') +
          '）'
        if (
          !checks.length ||
          !observed(angle, scene, result) ||
          checks.some((c) => c.status === 'unverified')
        )
          missing.push(scene.name + ' · 缺少目标轨迹或核对依据')
        else if (checks.some((c) => c.status === 'failed')) {
          mismatch = true
          proofs.push(scene.name + '（发现偏差）')
        } else if (checks.some((c) => c.status === 'risk')) {
          uncertain = true
          missing.push(scene.name + ' · 已到达，待确认')
        } else if (checks.every((c) => c.status === 'passed')) proofs.push(label)
        else missing.push(scene.name + ' · 尚未核对')
      } else if (!result.assertions?.length || result.status === 'failed') {
        uncertain = true
        missing.push(scene.name + (result.status === 'failed' ? '执行失败' : '未设预期'))
      } else if (!observed(angle, scene, result))
        missing.push(scene.name + '缺少对应轨迹或预期')
      else if (scene.expectationSource === 'ai' && result.verdict === 'risk') {
        uncertain = true
        missing.push(scene.name + ' · 已到达，待确认')
      } else if (result.verdict === 'unverified')
        missing.push(scene.name + ' · 缺少目标轨迹或核对依据')
      else if (
        scene.expectationSource === 'ai'
          ? result.verdict === 'failed'
          : mismatchFor(angle, result)
      ) {
        mismatch = true
        proofs.push(scene.name + '（有偏差）')
      } else proofs.push(scene.name)
    }
    const status = mismatch
      ? '发现偏差'
      : proofs.length
        ? '已验证'
        : uncertain
          ? '无法判断'
          : '未验证'
    list.push({
      label: angle,
      status,
      details:
        proofs.join('、') || (missing.length ? missing.join('、') : '本轮没有对应的检查场景'),
      angle,
    })
    if (missing.length && proofs.length)
      list.push({
        label: angle + ' · 缺口',
        status: uncertain ? '无法判断' : '未验证',
        details: missing.join('、'),
        angle,
      })
  }
  for (const node of definition.nodes) {
    const title = registry[node.type].label + ' · ' + node.id
    if (node.type === 'copy' || node.type === 'classify') {
      list.push({
        label: title,
        status: '无法判断',
        details: '仅使用模拟输出，真实模型效果未验证',
      })
      continue
    }
    const reached = rows.filter(({ result }) =>
      result?.state.steps.some((s) => s.nodeId === node.id),
    )
    if (!reached.length)
      list.push({ label: title, status: '未验证', details: '未到达这个节点' })
    else if (node.type === 'condition') {
      for (const port of ['yes', 'no']) {
        if (
          !reached.some(({ result }) =>
            result?.state.steps.some((s) => s.nodeId === node.id && s.port === port),
          )
        )
          list.push({
            label: title + ' · ' + (port === 'yes' ? '满足' : '不满足'),
            status: '未验证',
            details: '未到达这个出口',
          })
      }
    }
  }
  return list
}

export function groupRisks(run: RehearsalRun) {
  const groups = new Map<string, RehearsalResult[]>()
  for (const row of run.results) {
    if (
      row.verdict
        ? !['risk', 'failed'].includes(row.verdict)
        : row.status !== 'different' && row.status !== 'failed'
    )
      continue
    const cause =
      row.checks?.find((c) => c.status === 'failed') ??
      row.checks?.find((c) => c.status === 'risk') ??
      row.assertions?.flatMap((a) => a.differences)[0]
    const key = row.error || (cause ? cause.nodeId + ' · ' + cause.message : row.sceneId)
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  return [...groups.values()]
}

export function benefits(run: RehearsalRun) {
  const amounts = new Map<string, number>()
  const sum = (unit: string, count: number) => {
    if (!count) return
    const key = (count > 0 ? '多发 ' : '漏发 ') + unit
    amounts.set(key, (amounts.get(key) ?? 0) + Math.abs(count))
  }
  for (const { scene, result } of rowsByScene(run)) {
    for (const c of result?.checks ?? []) {
      if (c.status !== 'failed' || c.wanted === undefined || c.actual === undefined) continue
      if (Array.isArray(c.actual) && Array.isArray(c.wanted)) {
        const remaining = [...c.wanted]
        for (const amount of c.actual) {
          const match = remaining.indexOf(amount)
          if (match < 0) sum(amount / 100 + ' 元券', 1)
          else remaining.splice(match, 1)
        }
        for (const amount of remaining) sum(amount / 100 + ' 元券', -1)
      } else if (typeof c.actual === 'number' && typeof c.wanted === 'number')
        sum(c.field === 'sms' ? '短信' : '积分', c.actual - c.wanted)
    }
    if (result?.status !== 'different') continue
    for (const { actual, eventId } of result.assertions ?? []) {
      const want = scene.sample.expected?.find((e) => e.eventId === eventId)
      if (!want) continue
      // Questions and carried answers have their own checks above. Never
      // count a disputed or superseded prediction a second time.
      const checked = (field: string) =>
        result.checks?.some((c) => c.eventId === eventId && c.field === field)
      if (!checked('points')) sum('积分', actual.points - want.points)
      if (!checked('sms')) sum('短信', actual.sms - want.sms)
      if (checked('couponsFen')) continue
      const expected = [...want.couponsFen]
      for (const action of result.state.actions) {
        if (
          action.eventId !== eventId ||
          action.kind !== 'coupon' ||
          action.outcome !== '已发放'
        )
          continue
        const index = expected.indexOf(action.amountFen)
        if (index < 0) sum(action.template + ' ' + action.amountFen / 100 + ' 元券', 1)
        else expected.splice(index, 1)
      }
      for (const n of expected) sum(n / 100 + ' 元券', -1)
    }
  }
  return [...amounts].map(([label, n]) => label + ' × ' + n)
}
