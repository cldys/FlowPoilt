import { Decision } from './rehearsal-decision'
import {
  Outcomes,
  Branches,
  changesLabel,
  resultsOrder,
  conclusion,
} from './rehearsal-outcomes'
import './rehearsal-report.css'
import { benefits, coverage, groupRisks } from './rehearsal-evidence'
import { useMemo, useState } from 'react'
import {
  simulationExample,
  workflowDefinition,
  registry,
  sameRehearsalRules,
  type RehearsalCheck,
  type RehearsalRun,
  type WorkflowDefinition,
  type SimulationStep,
  type SimulationCommand,
  type RehearsalScene,
  type RehearsalResult,
} from '@flowpilot/contracts'
import { time, scopes } from './rehearsal-history'
import { SceneDetail, behavior, reward } from './rehearsal-scenes'

type Props = {
  onReview: (r: RehearsalRun) => void
  denied: () => void
  run: RehearsalRun
  baseline?: RehearsalRun
  definition: WorkflowDefinition
  brief: string
  busy: boolean
  readonly: boolean
  invalid: boolean
  advance: (command: SimulationCommand) => void
  restart: (ids: string[]) => void
  back: () => void
  supplement: (focus: string) => void
  locate: (id: string, steps: SimulationStep[]) => void
}
const labels = {
  pending: '未完成',
  passed: '符合预期',
  different: '有偏差',
  failed: '执行失败',
  observed: '仅观察',
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
export function sameCanvas(a: WorkflowDefinition, b: WorkflowDefinition) {
  const left = workflowDefinition.safeParse(a)
  const right = workflowDefinition.safeParse(b)
  return left.success && right.success && same(left.data, right.data)
}
function inputs(scene: RehearsalScene) {
  const { initialState, events, expected } = simulationExample.parse(scene.sample)
  return { initialState, events, expected }
}
const sceneOf = (run: RehearsalRun, id: string) => run.set.scenes.find((s) => s.id === id)!
const problem = (r: RehearsalResult) =>
  r.verdict ? r.verdict === 'failed' : r.status === 'different' || r.status === 'failed'
function comparison(run: RehearsalRun, baseline?: RehearsalRun) {
  const tally = new Map<string, number>()
  const add = (s: string, n = 1) => tally.set(s, (tally.get(s) ?? 0) + n)
  const prior =
    baseline?.set.setId === run.set.setId &&
    (run.summary || sameRehearsalRules(run.set.brief, baseline.set.brief))
      ? baseline
      : undefined
  if (run.summary) {
    for (const r of run.results)
      if (r.comparison && r.comparison !== 'same') add(changesLabel[r.comparison])
    const removed = prior?.sceneIds.filter(
      (id) => !run.set.scenes.some((s) => s.id === id),
    ).length
    if (removed) add('已移除', removed)
  } else if (prior)
    for (const next of run.results) {
      const prev = prior.results.find((r) => r.sceneId === next.sceneId)
      const original = prior.set.scenes.find((s) => s.id === next.sceneId)
      if (!original) add('新增场景')
      else if (!same(inputs(original), inputs(sceneOf(run, next.sceneId)))) add('已改写')
      else if (!prev || prev.status === 'pending' || prev.status === 'observed')
        add('无可比结果')
      else if (problem(next)) add(problem(prev) ? '仍存在' : '新增偏差')
      else if (next.status === 'passed' && problem(prev)) add('已修复')
    }
  const omitted = new Set(
    [
      ...(run.summary ? [] : (prior?.sceneIds ?? [])),
      ...run.set.scenes.map((s) => s.id),
    ].filter((id) => !run.sceneIds.includes(id)),
  )
  return (
    <>
      {[...tally].map(([label, n]) => (
        <span key={label}>
          {n} 个{label}
        </span>
      ))}
      {omitted.size > 0 && <b>另 {omitted.size} 个场景未复测</b>}
    </>
  )
}
function Clock({ run, busy, advance }: Pick<Props, 'run' | 'busy' | 'advance'>) {
  const [at, set] = useState('')
  const stamp = Date.parse(at + '+08:00')
  const { now, jobs, cursor } = run.results[0]!.state
  const future = sceneOf(run, run.sceneIds[0]!)
    .sample.events.map((e) => Date.parse(e.occurredAt))
    .sort((a, b) => a - b)[cursor]
  const wake = Math.min(...jobs.filter((j) => j.nodeId).map((j) => j.readyAt))
  const next = Math.min(wake, future ?? Infinity)
  return (
    <div className="rhLine">
      <b>虚拟时钟 · {time(now)}</b>
      {Number.isFinite(next) && next > now && (
        <small>
          {future === next ? '下一事件' : '等待至'} {time(next)}
        </small>
      )}
      <button disabled={busy} onClick={() => advance({ mode: 'step' })}>
        单步
      </button>
      <button disabled={busy} onClick={() => advance({ mode: 'next' })}>
        下一时刻
      </button>
      <input
        aria-label="目标时间（北京时间）"
        type="datetime-local"
        step="1"
        value={at}
        onChange={(e) => set(e.target.value)}
      />
      <button
        disabled={busy || !(stamp >= now)}
        onClick={() => advance({ mode: 'until', at: new Date(stamp).toISOString() })}
      >
        推进至
      </button>
      {stamp < now && <span>虚拟时钟不能倒退</span>}
      <button className="primary" disabled={busy} onClick={() => advance({ mode: 'all' })}>
        运行至结束
      </button>
    </div>
  )
}
function timeline(scene: RehearsalScene, result: RehearsalResult) {
  const { state } = result
  return scene.sample.initialState.users.map((u) => {
    const events = scene.sample.events.filter((e) => e.userId === u.userId)
    const lines = [
      ...events
        .filter((e) => Date.parse(e.occurredAt) <= state.now)
        .map((e) => ({ at: Date.parse(e.occurredAt), text: behavior(e) })),
      ...state.actions
        .filter((a) => a.userId === u.userId)
        .map((a) => ({
          at: a.at,
          text:
            (a.kind === 'coupon'
              ? a.template + ' · ' + a.amountFen / 100 + ' 元券'
              : a.kind === 'points'
                ? a.points + ' 积分'
                : '短信 · ' + a.message) +
            ' · ' +
            a.outcome,
        })),
      ...state.jobs.flatMap((j) => {
        const step = state.steps.filter((s) => s.eventId === j.eventId).at(-1)
        return step && j.reason && events.some((e) => e.eventId === j.eventId)
          ? [{ at: step.at, text: j.reason }]
          : []
      }),
    ].sort((a, b) => a.at - b.at)
    return (
      <div key={u.userId} className="rhTimeline">
        <b>
          {u.name ?? u.userId} · {u.isMember ? '会员' : '非会员'} ·{' '}
          {state.actions.filter((a) => a.kind === 'sms' && a.userId === u.userId).length} 条短信
        </b>
        {lines.map((line, i) => (
          <div key={i}>
            <small>{time(line.at)}</small>　{line.text}
          </div>
        ))}
      </div>
    )
  })
}

export function RehearsalReport({
  run,
  onReview,
  denied,
  baseline,
  definition,
  brief,
  busy,
  readonly,
  invalid,
  advance,
  restart,
  back,
  supplement,
  locate,
}: Props) {
  const {
    set,
    results,
    total,
    scope,
    different,
    failed,
    observed,
    done,
    completed,
    definitionSnapshot: snapshot,
  } = run
  const issues = results.filter(problem)
  const { summary } = run
  const [review, confirm] = useState<{ scene: RehearsalScene; check: RehearsalCheck }>()
  const [view, choose] = useState(!summary && issues.length ? '风险问题' : '全部场景')
  const order = Object.keys(resultsOrder) as (keyof typeof resultsOrder)[]
  const rank = (r: RehearsalResult) => order.indexOf(r.verdict ?? 'pending')
  const rows = summary
    ? results
        .filter((r) =>
          view === '查看待确认问题'
            ? r.checks?.some((c) => c.status === 'risk')
            : !Object.values(resultsOrder).includes(view) ||
              resultsOrder[r.verdict ?? 'pending'] === view,
        )
        .sort((a, b) => rank(a) - rank(b))
    : results
  const byIssue = view === '相同问题' || view === '风险问题'
  const showCoverage = view === '查看流程覆盖' || view === '规则覆盖'
  const [step, inspect] = useState<SimulationStep>()
  const old = !set.brief.trim() || !sameRehearsalRules(brief, set.brief)
  const stale = !sameCanvas(snapshot, definition)
  const scenes = set.scenes
  const passed = results.filter((r) => r.status === 'passed').length
  const exists = (id: string) =>
    definition.nodes.some(
      (n) => n.id === id && n.type === snapshot.nodes.find((s) => s.id === id)?.type,
    )
  const evidence = useMemo(() => coverage(run), [run])
  const gaps = [
    ...new Set(
      evidence.flatMap((row) => (row.angle && row.status !== '已验证' ? [row.angle] : [])),
    ),
  ]
  const risks = groupRisks(run)
  const changes = benefits(run)
  const selectable = !busy && !invalid && !!run.setVersionId
  return (
    <>
      <div className="rhLine rhMetrics">
        <b>{summary ? '预演结果' : '预演报告'}</b>
        <span>{scopes[scope]}</span>
        {readonly && <b>只读回放</b>}
        {summary ? (
          <>
            {order.map((k) =>
              k === 'pending' && done ? null : (
                <button
                  key={k}
                  aria-label={resultsOrder[k]}
                  aria-pressed={view === resultsOrder[k]}
                  onClick={() => choose(resultsOrder[k])}
                >
                  {resultsOrder[k]} {summary[k]}
                </button>
              ),
            )}
            <small>
              {summary.passed - summary.technical} / {total} 个场景符合预期 · 仅执行检查通过{' '}
              {summary.technical} 个
              {summary.errors ? ' · 执行异常 ' + summary.errors + ' 个' : ''}
            </small>
          </>
        ) : (
          <>
            <strong>
              {passed} / {total} 个场景符合预期
            </strong>
            {!!different && <b className="rhRed">{different} 个偏差</b>}
            {!!failed && <b className="rhRed">{failed} 个执行失败</b>}
            {!!observed && <b>{observed} 个仅观察</b>}
          </>
        )}
        {!done && (
          <b role="status">
            已完成 {completed} / {total}
          </b>
        )}
        {done && comparison(run, baseline)}
        {!summary && old && (
          <span className="rhRed">
            {set.brief ? '按原规则对照' : '原规则未知'} · 不代表当前规则
          </span>
        )}
        {gaps.length > 0 && <small>待核对 {gaps.length} 个方向</small>}
        {stale && <span className="rhRed">画布已修改，等待复测</span>}
      </div>
      {!done && scope === 'debug' && <Clock {...{ run, busy, advance }} />}
      <div className="rhLine rhOptions">
        {(summary
          ? ['全部场景', '查看待确认问题', '相同问题', '用户明细', '查看流程覆盖']
          : ['风险问题', '全部场景', '用户明细', '规则覆盖']
        ).map((v) => (
          <button key={v} aria-label={v} aria-pressed={view === v} onClick={() => choose(v)}>
            {v}
            {v === '查看待确认问题' && '（' + summary?.questions + '）'}
          </button>
        ))}
        <small>北京时间 · 仅核验已运行范围 · AI 节点使用模拟输出</small>
      </div>
      <div className="rhScroll" key={view}>
        {summary && showCoverage && <Branches run={run} />}
        {summary && !showCoverage && !(byIssue ? risks : rows).length && (
          <p>本轮暂无符合该筛选的场景。</p>
        )}
        {view === '风险问题' && !issues.length && (
          <p>{done ? '本轮没有检测到偏差，请核对覆盖范围。' : '尚有未完成场景。'}</p>
        )}
        {byIssue && !!changes.length && (
          <div className="rhBasis">模拟权益差异　{changes.join('　·　')}</div>
        )}
        {showCoverage
          ? evidence.map((row, i) => (
              <div key={i} className="rhLine">
                <b>{row.label}</b>
                <span className={row.status === '发现偏差' ? 'rhRed' : ''}>{row.status}</span>
                <span className="rhFill">{row.details}</span>
                {row.angle && row.status !== '已验证' && (
                  <button
                    disabled={!selectable || scenes.length >= 50}
                    onClick={() => supplement(row.angle!)}
                  >
                    补测{row.angle}
                  </button>
                )}
              </div>
            ))
          : (byIssue ? risks : rows.map((r) => [r])).map((group) => (
              <div key={group[0]!.sceneId}>
                {group.length > 1 && (
                  <div className="rhBasis">同一问题涉及 {group.length} 个场景</div>
                )}
                {group.map((r, index) => {
                  const s = sceneOf(run, r.sceneId)
                  const { state } = r
                  const diff = r.assertions?.flatMap((a) => a.differences) ?? []
                  const primary = (summary && diff.find((d) => d.field === 'error')) ?? diff[0]
                  const related = r.checks?.find(
                    (c) => c.status === 'failed' || c.status === 'risk',
                  )
                  const node =
                    (summary ? state.steps.find((s) => s.error)?.nodeId : undefined) ??
                    primary?.nodeId ??
                    related?.nodeId ??
                    state.steps.find((s) => s.error)?.nodeId
                  const target = snapshot.nodes.find((n) => n.id === node)
                  const label =
                    primary?.message.includes('限领') || related?.message.includes('跨日')
                      ? '限领规则'
                      : primary?.message.includes('金额') ||
                          (target?.type === 'condition' &&
                            JSON.stringify(target.config).includes('.paidAmountFen'))
                        ? '金额判断'
                        : '相关配置'
                  return (
                    <article key={s.id} className="rhResult">
                      <div className="rhLine">
                        <b>{s.name}</b>
                        <strong className={problem(r) ? 'rhRed' : ''}>
                          {summary ? conclusion(r) : labels[r.status]}
                        </strong>
                        <b>{r.error || primary?.message}</b>
                        {r.comparison && <small>{changesLabel[r.comparison]}</small>}
                        <span className="rhFill" />
                        {index === 0 &&
                          node &&
                          (exists(node) ? (
                            <button onClick={() => locate(node, state.steps)}>
                              定位{label}
                            </button>
                          ) : (
                            <span>节点已删除或类型已变化，请查看当时快照</span>
                          ))}
                      </div>
                      {view === '用户明细' ? (
                        timeline(s, r)
                      ) : (
                        <>
                          {summary ? (
                            <Outcomes
                              row={r}
                              scene={s}
                              previous={
                                baseline?.id === run.priorFullId
                                  ? baseline.results.find((p) => p.sceneId === r.sceneId)
                                  : undefined
                              }
                              review={
                                done && scope !== 'debug' && !busy
                                  ? (check) => confirm({ scene: s, check })
                                  : undefined
                              }
                            />
                          ) : (
                            <div>{s.purpose}</div>
                          )}
                          {r.assertions?.map((a) => {
                            if (summary && a.differences.some((d) => d.field === 'error'))
                              return null
                            const want = s.sample.expected?.find((w) => w.eventId === a.eventId)
                            const event = s.sample.events.find((e) => e.eventId === a.eventId)
                            return (
                              <div
                                key={a.eventId}
                                className={a.differences.length ? 'rhRed' : ''}
                              >
                                {a.actual.userId} · {event && behavior(event)}　预期{' '}
                                {want && reward(want)}　实际 {reward(a.actual)}
                                {a.differences.some((d) => d.field === 'at') && (
                                  <span>
                                    　预期动作时刻{' '}
                                    {want?.actions
                                      ?.map((w) => w.at && time(w.at))
                                      .filter(Boolean)
                                      .join('、')}
                                    ，实际{' '}
                                    {a.actual.actions
                                      ?.map((w) => w.at && time(w.at))
                                      .join('、')}
                                  </span>
                                )}
                                {a.differences.length > 0 && (
                                  <small>
                                    　{a.differences.map((d) => d.message).join('、')}
                                  </small>
                                )}
                              </div>
                            )
                          })}
                          <details open={scope === 'debug'}>
                            <summary>
                              查看输入、预期与节点轨迹（{state.steps.length} 步）
                            </summary>
                            <SceneDetail scene={s} definition={snapshot} />
                            <div className="rhOptions">
                              {state.steps.map((st, i) => (
                                <button
                                  key={i}
                                  onClick={() => {
                                    inspect(st)
                                    if (exists(st.nodeId)) locate(st.nodeId, state.steps)
                                  }}
                                >
                                  {registry[st.type].label} {st.outcome}
                                </button>
                              ))}
                            </div>
                            {step && state.steps.includes(step) && (
                              <pre>
                                {JSON.stringify(
                                  {
                                    当时配置: snapshot.nodes.find((n) => n.id === step.nodeId),
                                    输入输出: step,
                                  },
                                  null,
                                  2,
                                )}
                              </pre>
                            )}
                            {timeline(s, r)}
                            <details>
                              <summary>高级调试 · 节点快照和动作流水</summary>
                              <pre>{JSON.stringify({ snapshot, state }, null, 2)}</pre>
                            </details>
                          </details>
                        </>
                      )}
                    </article>
                  )
                })}
              </div>
            ))}
        <small>
          {set.name} · {time(run.createdAt)} ·{' '}
          {summary ? '场景版本 ' + set.version : set.brief || '原规则未知'}
        </small>
      </div>
      <footer className="rhBar">
        <button disabled={busy} onClick={back}>
          {run.setVersionId ? (summary ? '返回场景清单' : '返回场景') : '整轮导入为待核对场景'}
        </button>
        {run.setVersionId && (
          <>
            <button
              disabled={!selectable || scenes.length >= 50}
              onClick={() => supplement(gaps.join('、'))}
            >
              补充未测场景
            </button>
            <span className="rhFill" />
            {!!issues.length && (
              <button
                disabled={!selectable}
                onClick={() => restart(issues.map((r) => r.sceneId))}
              >
                {summary ? '复测失败场景' : '仅复测异常场景'}
              </button>
            )}
            <button
              className="primary"
              disabled={!selectable}
              onClick={() => restart(scenes.map((s) => s.id))}
            >
              {readonly ? '用当前画布复测' : '全部重新预演'}
            </button>
          </>
        )}
      </footer>
      {review && (
        <Decision
          run={run}
          {...review}
          close={() => confirm(undefined)}
          onReview={onReview}
          denied={denied}
        />
      )}
    </>
  )
}
