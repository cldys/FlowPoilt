import {
  registry,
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
  const { initialState, events, expected = [] } = scene.sample
  const { steps, actions } = result.state
  const field = (key: string) =>
    steps.some(
      (s) =>
        s.type === 'condition' && Object.keys(s.variables).some((k) => k.endsWith('.' + key)),
    )
  const paid = events.filter((e) => e.type === 'order.paid')
  const has = (type: string) => steps.some((s) => s.type === type)
  switch (angle) {
    case '参与资格':
      return field('isMember')
    case '等级边界':
      return field('level') && initialState.users.some((u) => u.level !== undefined)
    case '金额边界':
      return !!paid.length && field('paidAmountFen')
    case '重复领取':
      return new Set(paid.map((e) => e.userId)).size < paid.length && has('coupon')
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
    ...recommendScenes(set.brief, definition).angles,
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
      else if (!result.assertions?.length || result.status === 'failed') {
        uncertain = true
        missing.push(scene.name + (result.status === 'failed' ? '执行失败' : '未设预期'))
      } else if (!observed(angle, scene, result))
        missing.push(scene.name + '缺少对应轨迹或预期')
      else if (mismatchFor(angle, result)) {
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
      details: proofs.join('、') || (!missing.length ? '本轮没有对应的检查场景' : ''),
      angle,
    })
    if (missing.length)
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
    if (row.status !== 'different' && row.status !== 'failed') continue
    const cause = row.assertions?.flatMap((a) => a.differences)[0]
    const key = cause ? cause.nodeId + ' · ' + cause.message : row.error || row.sceneId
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
    if (result?.status !== 'different') continue
    for (const { actual, eventId } of result.assertions ?? []) {
      const want = scene.sample.expected?.find((e) => e.eventId === eventId)
      if (!want) continue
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
      sum('积分', actual.points - want.points)
      sum('短信', actual.sms - want.sms)
    }
  }
  return [...amounts].map(([label, n]) => label + ' × ' + n)
}
