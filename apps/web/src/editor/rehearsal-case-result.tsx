import { useState } from 'react'
import {
  registry,
  checkText,
  checksDifference,
  type RehearsalCheck,
  type RehearsalResult,
  type RehearsalRun,
  type RehearsalScene,
  type SimulationStep,
  type WorkflowDefinition,
} from '@flowpilot/contracts'
import { conditionText } from './condition-text'
import { time } from './rehearsal-history'
import {
  CaseInput,
  CaseValues,
  FocusedScene,
  SceneDetail,
  behavior,
  effectiveScene,
  expectationBasis,
  revealCase,
  reward,
} from './rehearsal-scenes'
import { Outcomes, changesLabel, conclusion, actual } from './rehearsal-outcomes'

const labels = {
  pending: '未完成',
  passed: '符合预期',
  different: '有偏差',
  failed: '执行失败',
  observed: '仅观察',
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

function StepOutcome({
  step,
  snapshot,
}: {
  step: SimulationStep
  snapshot: WorkflowDefinition
}) {
  if (step.error) return <> · {step.error}</>
  const node = snapshot.nodes.find((n) => n.id === step.nodeId)
  if (node?.type === 'condition')
    return (
      <>
        {step.port === 'yes' ? ' · 满足' : step.port === 'no' ? ' · 不满足' : ''}
        <small>{conditionText(node, snapshot)}</small>
      </>
    )
  if (step.wake) return <> · 等待至 {time(step.wake)}</>
  return step.outcome ? <> · {step.outcome}</> : null
}

type RowProps = {
  run: RehearsalRun
  scene: RehearsalScene
  row: RehearsalResult
  previous?: RehearsalResult
  definition: WorkflowDefinition
  locate: (id: string, steps: SimulationStep[]) => void
  review?: (c: RehearsalCheck) => void
  showLocation: boolean
  userView: boolean
}

export function CaseResult({
  run,
  scene: s,
  row: r,
  previous,
  definition,
  locate,
  review,
  showLocation,
  userView,
}: RowProps) {
  const { summary, definitionSnapshot: snapshot } = run
  const [expanded, toggle] = useState(run.scope === 'debug')
  const [step, inspect] = useState<SimulationStep>()
  const { state } = r
  const effective = effectiveScene(s, r.criteria)
  const { expected } = effective.sample
  const reviewed = r.checks?.some((c) => c.decision === 'accept' || c.decision === 'reject')
  // Preserve the original comparison, but let the question and its decision
  // speak for a disputed field in both the row and its expanded details.
  const comparisons = r.assertions?.map((a) => {
    const want = expected?.find((e) => e.eventId === a.eventId)
    const questions = r.checks?.filter((c) => c.eventId === a.eventId && c.kind === 'question')
    const differences = a.differences.filter(
      (d) => !questions?.some((c) => checksDifference(c, d.field, want, s)),
    )
    return { ...a, want, differences }
  })
  const diff = comparisons?.flatMap((a) => a.differences) ?? []
  const primary = diff.find((d) => d.field === 'error') ?? diff[0]
  const related =
    r.checks?.find((c) => c.status === 'failed') ?? r.checks?.find((c) => c.status === 'risk')
  const node = state.steps.find((st) => st.error)?.nodeId ?? primary?.nodeId ?? related?.nodeId
  const target = snapshot.nodes.find((n) => n.id === node)
  const label =
    primary?.message.includes('限领') ||
    (related && related.nodeId === node && /跨日|限领/.test(related.message))
      ? '限领规则'
      : primary?.message.includes('金额') ||
          (target?.type === 'condition' &&
            JSON.stringify(target.config).includes('.paidAmountFen'))
        ? '金额判断'
        : '相关配置'
  const exists = (id: string) =>
    definition.nodes.some(
      (n) => n.id === id && n.type === snapshot.nodes.find((s) => s.id === id)?.type,
    )
  const ai = s.expectationSource === 'ai'
  const failed = r.status === 'failed'
  const active = expanded || userView
  const receipts = r.assertions?.map((a) => a.actual)
  return (
    <tbody className="rhResult">
      <tr>
        <td>
          <b>{s.name}</b>
          <FocusedScene origin={s.origin} />
          {r.comparison && r.comparison !== 'same' && (
            <small>{changesLabel[r.comparison]}</small>
          )}
        </td>
        <td>
          <CaseInput scene={s} definition={snapshot} />
        </td>
        <td>
          {expected ? (
            <CaseValues values={expected} />
          ) : r.criteria?.length ? (
            r.criteria.map((c) => (
              <div key={c.eventId + c.field}>
                {c.eventId} · {checkText(c.field, c.expected!)}
              </div>
            ))
          ) : (
            '未设预期'
          )}
          {r.criteria?.length ? (
            <small>沿用已确认预期</small>
          ) : (
            ai && <small>{expectationBasis(s)}</small>
          )}
        </td>
        <td className="rhActual">
          {failed ? (
            '执行中断'
          ) : r.status === 'pending' ? (
            '尚未完成'
          ) : receipts?.length ? (
            <CaseValues values={receipts} />
          ) : (
            state.jobs.map((job) => <div key={job.eventId}>{actual(r, job.eventId)}</div>)
          )}
        </td>
        <td>
          <strong className={'rhStatus ' + (r.verdict ?? r.status)}>
            {summary ? conclusion(r, ai) : labels[r.status]}
          </strong>
          {(r.error || primary) && (
            <small className="rhRed">{r.error || primary?.message}</small>
          )}
          {reviewed && <small>本轮已人工核对</small>}
        </td>
        <td>
          <button
            aria-expanded={expanded}
            onClick={(event) => {
              if (!expanded) revealCase(event.currentTarget)
              toggle(!expanded)
            }}
          >
            {expanded ? '收起' : '详情'}
          </button>
          {showLocation &&
            node &&
            (exists(node) ? (
              <button className="rhLocate" onClick={() => locate(node, state.steps)}>
                定位{label}
              </button>
            ) : (
              <small>节点已删除或类型已变化，请查看当时快照</small>
            ))}
        </td>
      </tr>
      {active && (
        <tr>
          <td colSpan={6}>
            {expanded && (
              <div className="rhCaseDetails">
                {summary && <Outcomes row={r} scene={s} previous={previous} review={review} />}
                {comparisons?.map((a) => {
                  if (
                    a.differences.some((d) => d.field === 'error') ||
                    (r.assertions?.length === 1 &&
                      !a.differences.some((d) => d.field === 'at') &&
                      !reviewed)
                  )
                    return null
                  const { want } = a
                  const event = s.sample.events.find((e) => e.eventId === a.eventId)
                  return (
                    <div key={a.eventId}>
                      {a.eventId} ·{a.actual.userId} · {event && behavior(event)}　执行前预期{' '}
                      {want && reward(want)}　实际 {reward(a.actual)}
                      {a.differences.some((d) => d.field === 'at') && (
                        <span>
                          　预期动作时刻{' '}
                          {want?.actions
                            ?.map((w) => w.at && time(w.at))
                            .filter(Boolean)
                            .join('、')}
                          ，实际 {a.actual.actions?.map((w) => w.at && time(w.at)).join('、')}
                        </span>
                      )}
                      {!!a.differences.length && (
                        <span className="rhRed">
                          {' '}
                          · {a.differences.map((d) => d.message).join('、')}
                        </span>
                      )}
                    </div>
                  )
                })}

                <b>节点轨迹（{state.steps.length} 步）</b>
                <div className="rhTrail">
                  {state.steps.map((st, i) => (
                    <button
                      key={i}
                      aria-pressed={step === st}
                      className={st.error || st.nodeId === node ? 'rhFault' : ''}
                      onClick={() => {
                        inspect(st)
                        if (exists(st.nodeId)) locate(st.nodeId, state.steps)
                      }}
                    >
                      <span>
                        {i + 1}. {registry[st.type].label}
                        <StepOutcome step={st} snapshot={snapshot} />
                      </span>
                      <small>
                        {st.eventId} · {time(st.at)}
                      </small>
                    </button>
                  ))}
                </div>
                {r.assertions?.length === 1 &&
                  diff.length > 1 &&
                  !reviewed &&
                  !diff.some((d) => d.field === 'at') && (
                    <span className="rhRed">
                      {diff
                        .slice(1)
                        .map((d) => d.message)
                        .join('、')}
                    </span>
                  )}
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
              </div>
            )}
            {expanded && (
              <SceneDetail
                result
                scene={effective}
                definition={run.set.sourceDefinition ?? snapshot}
              />
            )}
            {timeline(s, r)}
            {expanded && (
              <details>
                <summary>高级调试 · 节点快照和动作流水</summary>
                <pre>{JSON.stringify({ snapshot, state }, null, 2)}</pre>
              </details>
            )}
          </td>
        </tr>
      )}
    </tbody>
  )
}
