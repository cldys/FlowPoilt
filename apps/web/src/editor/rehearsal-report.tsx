import { Decision } from './rehearsal-decision'
import { Branches, changesLabel, resultsOrder } from './rehearsal-outcomes'
import { CaseResult } from './rehearsal-case-result'
import './rehearsal-report.css'
import { benefits, coverage, groupRisks } from './rehearsal-evidence'
import { Fragment, useMemo, useState } from 'react'
import {
  simulationExample,
  workflowDefinition,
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
  const rows = summary
    ? results.filter((r) =>
        view === '查看待确认问题'
          ? r.checks?.some((c) => c.status === 'risk')
          : !Object.values(resultsOrder).includes(view) ||
            resultsOrder[r.verdict ?? 'pending'] === view,
      )
    : results
  const byIssue = view === '相同问题' || view === '风险问题'
  const showCoverage = view === '查看流程覆盖' || view === '规则覆盖'
  const [analysis, toggleAnalysis] = useState(false)
  const old = !set.brief.trim() || !sameRehearsalRules(brief, set.brief)
  const stale = !sameCanvas(snapshot, definition)
  const scenes = set.scenes
  const passed = results.filter((r) => r.status === 'passed').length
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
            <button
              aria-label="全部场景"
              aria-pressed={view === '全部场景'}
              onClick={() => choose('全部场景')}
            >
              全部 {total}
            </button>
            {order.map((k) =>
              summary[k] === 0 &&
              k !== 'passed' &&
              k !== 'failed' &&
              view !== resultsOrder[k] ? null : (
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
              {results.some((r) => sceneOf(run, r.sceneId).expectationSource === 'ai')
                ? '预期含 AI 建议，通过仅表示与用例预期一致'
                : summary.passed - summary.technical + ' / ' + total + ' 个场景符合预期'}
              {summary.technical ? ' · 仅执行检查通过 ' + summary.technical + ' 个' : ''}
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
        {summary && (
          <button
            className="rhAnalysis"
            aria-expanded={analysis}
            onClick={() => {
              if (analysis) choose('全部场景')
              toggleAnalysis(!analysis)
            }}
          >
            {analysis ? '收起分析' : '更多分析'}
          </button>
        )}
        {stale && <span className="rhRed">画布已修改，等待复测</span>}
      </div>
      {!done && scope === 'debug' && <Clock {...{ run, busy, advance }} />}
      {(!summary || analysis) && (
        <div className="rhLine rhOptions">
          {(summary
            ? ['查看待确认问题', '相同问题', '用户明细', '查看流程覆盖']
            : ['风险问题', '全部场景', '用户明细', '规则覆盖']
          ).map((v) => (
            <button key={v} aria-label={v} aria-pressed={view === v} onClick={() => choose(v)}>
              {v}
              {v === '查看待确认问题' && '（' + summary?.questions + '）'}
            </button>
          ))}
          <small>北京时间 · 仅核验已运行范围 · AI 节点使用模拟输出</small>
        </div>
      )}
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
        {showCoverage ? (
          evidence.map((row, i) => (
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
        ) : (
          <table className="rhResults" aria-label="用例执行结果">
            <thead>
              <tr>
                <th>用例</th>
                <th>输入</th>
                <th>预期结果</th>
                <th>实际结果</th>
                <th>执行结果</th>
                <th>操作</th>
              </tr>
            </thead>
            {(byIssue ? risks : rows.map((r) => [r])).map((group) => (
              <Fragment key={group[0]!.sceneId}>
                {group.length > 1 && (
                  <tbody>
                    <tr>
                      <td className="rhBasis" colSpan={6}>
                        同一问题涉及 {group.length} 个场景
                      </td>
                    </tr>
                  </tbody>
                )}
                {group.map((r, index) => {
                  const scene = sceneOf(run, r.sceneId)
                  return (
                    <CaseResult
                      key={r.sceneId}
                      {...{ run, scene, definition, locate }}
                      row={r}
                      userView={view === '用户明细'}
                      showLocation={index === 0}
                      previous={
                        baseline?.id === run.priorFullId
                          ? baseline.results.find((p) => p.sceneId === r.sceneId)
                          : undefined
                      }
                      review={
                        done && scope !== 'debug' && !busy
                          ? (check) => confirm({ scene, check })
                          : undefined
                      }
                    />
                  )
                })}
              </Fragment>
            ))}
          </table>
        )}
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
            {(!summary || analysis) && (
              <button
                disabled={!selectable || scenes.length >= 50}
                onClick={() => supplement(gaps.join('、'))}
              >
                补充未测场景
              </button>
            )}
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
