import { useState, useEffect, useRef } from 'react'
import { ChevronLeft, ChevronRight, Play, Pause } from 'lucide-react'
import {
  registry,
  type Scene,
  type SceneRun,
  type Expectation,
  type SimulationEvent,
  type SimulationStep,
} from '@flowpilot/contracts'
import { Graph, summary } from './graph'

function reward(x: Expectation) {
  return (
    [
      ...x.couponsFen.map((c) => c / 100 + ' 元券'),
      ...(x.points ? [x.points + ' 分'] : []),
      ...(x.sms ? [x.sms + ' 条短信'] : []),
    ].join('、') || '无新增'
  )
}
function label(scene: Scene, e: SimulationEvent) {
  const data = scene.seed.sample.initialState
  const u = data.users.find((u) => u.userId === e.userId)!
  if (e.type === 'order.paid') return e.orderId + ' · ¥' + (e.paidAmountFen / 100).toFixed(2)
  if (e.type === 'user.login') return '第 2 天登录'
  if (e.type === 'user.registered') return '注册'
  if (scene.code === 'S02') return 'LV' + u.level
  if (scene.code === 'S04')
    return Date.parse(data.startAt) - Date.parse(u.lastLogin!) === 2592000000
      ? '整 30 天'
      : '30 天零 1 秒'
  return '手动触发'
}
const time = (ms: number) =>
  new Date(ms).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
function values(fields: SimulationStep['output']) {
  return (
    Object.entries(fields)
      .map(([k, v]) => k + ' = ' + v)
      .join('，') || '—'
  )
}
export function Report({ scene, run }: { scene: Scene; run: SceneRun | null }) {
  const events = run?.events ?? scene.seed.sample.events
  const expected = run?.expected ?? scene.seed.sample.expected
  const doc = run
    ? { layout: run.meta.layout, definition: run.definitionSnapshot }
    : scene.draft
  const steps = run?.state.steps ?? []
  const failed = run?.assertions?.find((x) => x.differences.length)
  const focus = steps.findIndex(
    (t) => t.eventId === failed?.eventId && t.nodeId === failed.differences[0]?.nodeId,
  )
  const [index, setIndex] = useState(focus >= 0 ? focus : Math.max(steps.length - 1, 0))
  const [node, setNode] = useState('')
  const [playing, play] = useState(false)
  const section = useRef<HTMLDivElement>(null)
  const step = node ? undefined : steps[index]
  const id = node || step?.nodeId || doc.definition.nodes[0]!.id
  const event = events.find((e) => e.eventId === step?.eventId)
  const selected = doc.definition.nodes.find((n) => n.id === id)!
  const path = steps.filter((t) => t.eventId === step?.eventId)
  const jump = (i: number) => {
    play(false)
    setNode('')
    setIndex(i)
  }
  useEffect(() => {
    if (!playing) return
    if (index >= steps.length - 1) {
      play(false)
      return
    }
    const timer = setTimeout(() => setIndex(index + 1), 800)
    return () => clearTimeout(timer)
  }, [playing, index, steps.length])
  return (
    <section className="scBox scReport">
      <h2>{run ? '逐项核对' : '初始数据'}</h2>
      <p>仅使用合成数据。分类与文案均为预置模拟，不调用真实模型。</p>
      {scene.code === 'S06' && run && (
        <div className="scAdvice">
          <strong>
            {run.done
              ? '积分已恢复'
              : run.meta.mode === 'exhaust'
                ? '重试耗尽 · 停在积分节点'
                : '首次超时 · 等待恢复'}
          </strong>
          <p>只影响本轮。恢复从积分节点继续，保留发券回执。</p>
          {run.state.steps
            .filter((x) => x.type === 'points')
            .map((x, i) => (
              <p key={i}>
                积分请求 {i + 1} · {x.error ?? x.outcome}
              </p>
            ))}
        </div>
      )}

      <div className="scTable">
        <div>
          <b>事件 / 用户</b>
          <b>预期</b>
          <b>实际</b>
          <b>结果</b>
        </div>
        {events.map((e, i) => {
          const wanted = expected?.find((x) => x.eventId === e.eventId)
          const actual = run?.assertions?.find((x) => x.eventId === e.eventId)
          const problem = actual?.differences[0]
          const job = run?.state.jobs.find((x) => x.eventId === e.eventId)
          const target = steps.findIndex(
            (x) =>
              x.eventId === e.eventId &&
              (problem
                ? x.nodeId === problem.nodeId
                : job?.nodeId
                  ? !!x.error
                  : x.type === 'coupon' || x.type === 'points' || x.type === 'sms'),
          )
          const fallback = steps.map((x) => x.eventId).lastIndexOf(e.eventId)
          const to = target >= 0 ? target : fallback
          const actions = run?.state.actions.filter((x) => x.eventId === e.eventId)
          const result = actions
            ?.map((x) =>
              x.kind === 'coupon'
                ? x.outcome === '已发放'
                  ? x.amountFen / 100 + ' 元券'
                  : x.outcome
                : x.kind === 'sms'
                  ? '1 条短信'
                  : x.points + ' 分',
            )
            .join('、')
          return (
            <button
              className="scRow"
              key={e.eventId}
              disabled={to < 0}
              data-error={!!problem}
              aria-pressed={e.eventId === step?.eventId}
              onClick={() => {
                jump(to)
                section.current?.scrollIntoView({ block: 'nearest' })
              }}
            >
              <span>
                <b>{label(scene, e)}</b>
                <small>
                  {e.userId}
                  {e.type === 'order.paid' &&
                    ' · ' +
                      (scene.seed.sample.initialState.users.find((u) => u.userId === e.userId)
                        ?.isMember
                        ? '会员'
                        : '非会员')}
                </small>
              </span>
              <span>
                {wanted ? reward(wanted) : '写入事件'}
                <small>{wanted?.reason}</small>
              </span>
              <span>
                {actual
                  ? reward(actual.actual)
                  : result || (i < (run?.state.cursor ?? 0) ? '已接收' : '—')}
                <small>{job?.reason}</small>
              </span>
              <b>
                {problem
                  ? problem.message.split(' · ')[0]
                  : actual
                    ? '符合'
                    : job?.nodeId
                      ? scene.code === 'S06'
                        ? '待恢复'
                        : '等待中'
                      : job?.reason
                        ? '已结束'
                        : i < (run?.state.cursor ?? 0)
                          ? '已写入'
                          : '待运行'}
              </b>
            </button>
          )
        })}
      </div>
      {run?.assertions
        ?.filter((a) => a.differences.length)
        .map((a) => (
          <p key={a.eventId} className="scBad">
            {a.actual.orderId ?? a.actual.userId} ·{' '}
            {a.differences.map((d) => d.message).join('，')}
          </p>
        ))}
      {run?.state.actions
        .filter((a) => a.kind === 'sms')
        .map((a) => (
          <p key={a.eventId}>
            {a.userId} · 模拟短信　{a.message}
          </p>
        ))}
      {run?.state.steps
        .filter((x) => x.type === 'classify')
        .map((x) => (
          <p key={x.eventId}>
            {x.eventId} · 预置分类　{x.output.category}
          </p>
        ))}
      <div ref={section} className="scInspect">
        <h3>
          {run ? '本轮流程快照' : '初始流程'}
          {step && ' · ' + step.eventId}
        </h3>
        <Graph
          doc={doc}
          steps={path}
          current={id}
          pick={(key) => {
            const found = steps.findIndex(
              (t) => t.nodeId === key && t.eventId === step?.eventId,
            )
            if (found >= 0) jump(found)
            else {
              play(false)
              setNode(key)
            }
          }}
        />
        {steps.length > 0 && (
          <div className="scActions scPlayer">
            <button
              className="scBtn"
              aria-label="上一步"
              disabled={index === 0}
              onClick={() => jump(index - 1)}
            >
              <ChevronLeft size={15} />
            </button>
            <button
              className="scBtn"
              onClick={() => {
                if (!playing) {
                  setIndex(0)
                  setNode('')
                }
                play(!playing)
              }}
            >
              {playing ? (
                <>
                  <Pause size={14} />
                  停止回放
                </>
              ) : (
                <>
                  <Play size={14} />
                  播放时间线
                </>
              )}
            </button>
            <button
              className="scBtn"
              aria-label="下一步"
              disabled={index === steps.length - 1}
              onClick={() => jump(index + 1)}
            >
              <ChevronRight size={15} />
            </button>
            <small>
              {index + 1} / {steps.length} 步
            </small>
          </div>
        )}
        <div className="scFocus">
          <strong>
            {registry[selected.type].label} · {id}
          </strong>
          <span>{summary(selected)}</span>
          {step && (
            <>
              <p>
                {time(step.at)} · {step.eventId}{' '}
                {step.wake ? ' · 唤醒于 ' + time(step.wake) : ''}
              </p>
              <p>
                输入　{event?.userId}
                {event?.type === 'order.paid' &&
                  ' · ' + event.orderId + ' · 实付 ¥' + (event.paidAmountFen / 100).toFixed(2)}
                {Object.keys(step.variables).length > 0 && ' · ' + values(step.variables)}
              </p>
              <p>
                输出　{values(step.output)}　{step.error ?? step.outcome}{' '}
                {step.port === 'yes' ? '命中是分支' : step.port === 'no' ? '命中否分支' : ''}
              </p>
            </>
          )}
          <details>
            <summary>查看节点配置</summary>
            <pre>{JSON.stringify(selected.config, null, 2)}</pre>
          </details>
        </div>
        {run && (
          <details>
            <summary>完整时间线 · {steps.length} 步</summary>
            {steps.map((t, i) => (
              <button
                className="scTime"
                key={i}
                aria-pressed={index === i}
                onClick={() => jump(i)}
              >
                {time(t.at)}　{t.eventId}　{registry[t.type].label}　{t.error ?? t.outcome}
              </button>
            ))}
          </details>
        )}
        <details>
          <summary>查看原始样本、事件和预期</summary>
          <pre>
            {JSON.stringify(
              {
                initialState: run?.initialState ?? scene.seed.sample.initialState,
                events,
                expected,
              },
              null,
              2,
            )}
          </pre>
        </details>
      </div>
    </section>
  )
}
