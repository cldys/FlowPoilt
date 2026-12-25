import { useLayoutEffect, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  ChevronLeft,
  ChevronRight,
  FlaskConical,
  Sparkles,
  Play,
  StepForward,
  X,
  History,
  RotateCcw,
} from 'lucide-react'
import {
  registry,
  simulationExample,
  simulationTemplateOrder,
  workflowDefinition,
  type SimulationRun,
  type SimulationSummary,
  type SimulationCommand,
  type SimulationExample,
  type WorkflowDefinition,
  type WorkflowDocument,
  type Expectation,
  type SimulationStep,
  type NodeType,
  type TemplateName,
} from '@flowpilot/contracts'
import { api, ApiError } from '../api'
import { Dialog } from './transfer'
import { Preflight, type Candidate } from './preflight'
import './simulation.css'

const pretty = (v: unknown) => JSON.stringify(v, null, 2)
const stamp = (t: number | string) =>
  new Date(t).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
const localTime = (t: number) => new Date(t + 8 * 3600000).toISOString().slice(0, 19)
function benefits(e: Expectation) {
  const parts = [
    ...e.couponsFen.map((n) => '¥' + n / 100 + ' 券'),
    ...(e.points ? [e.points + ' 分'] : []),
    ...(e.sms ? [e.sms + ' 条短信'] : []),
  ]
  return parts.join('、') || '无奖励'
}
function score(run: SimulationRun) {
  if (!run.done) return '调试中'
  if (!run.assertions) return '未设置预期'
  return (
    run.assertions.filter((a) => !a.differences.length).length +
    ' / ' +
    run.assertions.length +
    ' 笔符合预期'
  )
}
function caseOf(r: SimulationRun): SimulationExample {
  return {
    initialState: r.initialState,
    name: r.name,
    events: r.events,
    expected: r.expected ?? undefined,
  }
}
function defaultTemplate(def: WorkflowDefinition): TemplateName {
  const has = (type: NodeType) => def.nodes.some((n) => n.type === type)
  if (has('paid')) return 'reward'
  if (has('register')) return 'welcome'
  if (has('classify')) return 'recall'
  if (has('manual') && has('coupon') && has('points') && has('sms')) return 'bundle'
  return 'levels'
}
type Props = {
  candidate?: { sample: SimulationExample; brief: string }
  workflowId: string
  document: WorkflowDocument
  revision: number
  brief: string
  invalid: boolean
  focus: (id: string) => void
  review: (runId: string, brief?: string) => void
  highlight: (steps: SimulationStep[]) => void
  close: () => void
}
type Operation =
  | { id: string }
  | { command: SimulationCommand; run?: SimulationRun; sample: SimulationExample }
export function SimulationLab({
  candidate,
  workflowId,
  document,
  revision,
  brief,
  invalid,
  focus,
  highlight,
  review,
  close,
}: Props) {
  const { definition } = document
  const [generating, setGenerating] = useState(false)
  const examples = useQuery({
    queryKey: ['simulation-examples'],
    queryFn: async () => simulationExample.array().parse(await api('/simulations/examples')),
  })
  const history = useQuery({
    queryKey: ['simulations', workflowId],
    queryFn: async () =>
      (await api('/simulations?workflowId=' + workflowId)) as SimulationSummary[],
    gcTime: 0,
  })
  const [choice, setChoice] = useState<number | 'history'>(() =>
    candidate ? -1 : simulationTemplateOrder.indexOf(defaultTemplate(definition)),
  )
  const [custom, setCustom] = useState<
    | {
        sample: SimulationExample
        plan?: Candidate
        brief?: string
      }
    | undefined
  >(candidate)
  const [editing, setEditing] = useState<string>()
  const [editError, setEditError] = useState('')
  const [run, setRun] = useState<SimulationRun>()
  const [previous, setPrevious] = useState<SimulationRun>()
  const [eventId, setEvent] = useState('')
  const selectedRow = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (run) selectedRow.current?.scrollIntoView({ block: 'nearest' })
  }, [run?.id, run?.done, eventId])
  const [position, setPosition] = useState(0)
  const [target, setTarget] = useState('')
  const [historical, setHistorical] = useState(false)
  const sample = run
    ? caseOf(run)
    : choice === -1
      ? custom?.sample
      : choice === 'history'
        ? undefined
        : examples.data?.[choice]
  const plan = choice === -1 ? custom?.plan : undefined
  const reviewBrief = choice === 'history' ? '' : choice === -1 ? custom?.brief : undefined
  const events = sample?.events ?? []
  const steps = run?.state.steps.filter((s) => s.eventId === eventId) ?? []
  const current = steps[position]
  const now = run?.state.now ?? Date.parse(sample?.initialState.startAt ?? '')
  const different =
    run &&
    (invalid ||
      JSON.stringify(workflowDefinition.parse(run.definitionSnapshot)) !==
        JSON.stringify(workflowDefinition.parse(definition)))
  function show(r: SimulationRun, key: string, nodeId?: string) {
    const path = r.state.steps.filter((s) => s.eventId === key)
    const index = nodeId ? path.findIndex((s) => s.nodeId === nodeId) : path.length - 1
    setEvent(key)
    setPosition(Math.max(0, index))
    const matches = (s: SimulationStep) =>
      definition.nodes.some((n) => n.id === s.nodeId && n.type === s.type)
    highlight(path.slice(0, index + 1))
    const s = path[index]
    if (s && matches(s)) focus(s.nodeId)
  }
  const work = useMutation({
    mutationFn: async (op: Operation): Promise<SimulationRun> => {
      if ('id' in op) return api('/simulations/' + op.id)
      if (op.run)
        return api('/simulations/' + op.run.id + '/advance', {
          version: op.run.version,
          command: op.command,
        })
      return api('/simulations', {
        ...op.sample,
        workflowId,
        definitionSnapshot: definition,
        command: op.command,
      })
    },
    onSuccess: (r, op) => {
      if ('id' in op) {
        setPrevious(undefined)
        // Historical runs store the inputs and expectations but not the rule text.
        setChoice('history')
      } else if (!op.run) setPrevious(run?.done ? run : undefined)
      setHistorical('id' in op && r.done)
      setRun(r)
      const first = r.assertions?.find((a) => a.differences.length)
      const last = r.state.steps.at(-1)
      const key =
        first?.eventId ??
        (r.done ? r.state.jobs[0]?.eventId : last?.eventId) ??
        r.events[0]!.eventId
      show(r, key, first?.differences[0]?.nodeId)
      setTarget('')
      void history.refetch()
    },
  })
  function reset(index: number) {
    setChoice(index)
    setRun(undefined)
    setHistorical(false)
    setPrevious(undefined)
    setTarget('')
    setEvent('')
    highlight([])
    work.reset()
  }
  function act(command: SimulationCommand, fresh = false) {
    if (sample && !work.isPending)
      work.mutate({ command, sample, run: fresh ? undefined : run })
  }
  function chooseStep(i: number) {
    if (run && steps[i]) show(run, eventId, steps[i]!.nodeId)
  }
  const locked = work.isPending || !sample
  const canStart = !locked && ((run && !run.done) || !invalid)
  const pending = run?.state.jobs.filter((j) => j.nodeId && j.readyAt > run.state.now) ?? []
  const at = target ? Date.parse(target + '+08:00') : now
  const error = work.error
  const selected = events.find((e) => e.eventId === eventId)
  const assertion = run?.assertions?.find((a) => a.eventId === eventId)
  const risks = run?.assertions?.filter((a) => a.differences.length) ?? []
  const wanted = sample?.expected?.find((e) => e.eventId === eventId)
  const snapshot = run?.definitionSnapshot.nodes.find((n) => n.id === current?.nodeId)
  const issued =
    run?.state.actions.filter((a) => a.kind === 'coupon' && a.outcome === '已发放') ?? []
  return (
    <section className="lab" aria-label="仿真沙箱" aria-busy={work.isPending}>
      <div className="labTop">
        <b>
          <FlaskConical size={16} />
          业务预检
        </b>
        <button disabled={invalid || work.isPending} onClick={() => setGenerating(true)}>
          <Sparkles size={14} />
          智能生成用例
        </button>
        <select
          aria-label="仿真用例"
          value={run ? 'active' : choice}
          disabled={work.isPending}
          onChange={(e) => reset(Number(e.target.value))}
        >
          {run && (
            <option value="active" disabled>
              {run.name}
            </option>
          )}
          {examples.data?.map((e, i) => (
            <option key={e.name} value={i}>
              {e.name}
            </option>
          ))}
          {custom && (
            <option value={-1}>
              {custom.plan?.origin ?? '自定义'} · {custom.sample.name}
            </option>
          )}
        </select>
        <button
          disabled={locked}
          onClick={() => {
            setEditing(pretty(sample))
            setEditError('')
          }}
        >
          编辑用例
        </button>
        <label className="labHistory">
          <History size={14} />
          <select
            aria-label="历史报告"
            disabled={work.isPending}
            value=""
            onChange={(e) => work.mutate({ id: e.target.value })}
          >
            <option value="" disabled>
              历史报告（{history.data?.length ?? 0}）
            </option>
            {history.data?.map((h) => (
              <option key={h.id} value={h.id}>
                {stamp(h.createdAt)} · {h.name} · {h.done ? '回放' : '续跑'} ·{' '}
                {h.id.slice(0, 6)}
              </option>
            ))}
          </select>
        </label>
        <span className="labSpace" />
        {run && (
          <button
            disabled={locked}
            onClick={() => {
              if (sample) {
                setCustom({ sample, plan, brief: reviewBrief })
                reset(-1)
              }
            }}
          >
            新一轮
          </button>
        )}
        {run?.done && run.assertions && (
          <button
            disabled={locked || !!different}
            title={different ? '画布已变化，请先重跑' : '结合本轮报告与活动原文分析'}
            onClick={() => review(run.id, reviewBrief)}
          >
            AI 预审本轮
          </button>
        )}
        {!run?.done ? (
          <>
            <button disabled={!canStart} onClick={() => act({ mode: 'step' })}>
              <StepForward size={14} />
              单步
            </button>
            <button disabled={!canStart} onClick={() => act({ mode: 'next' })}>
              下一时刻
            </button>
            <button
              className="primary"
              disabled={!canStart}
              onClick={() => act({ mode: 'all' })}
            >
              <Play size={13} />
              {run ? '运行至结束' : '确认并运行'}
            </button>
          </>
        ) : (
          <button
            className="primary"
            disabled={locked || invalid}
            onClick={() => act({ mode: 'all' }, true)}
          >
            <RotateCcw size={14} />
            按当前画布重跑
          </button>
        )}
        <button aria-label="关闭仿真" onClick={close}>
          <X size={16} />
        </button>
      </div>
      {(error || history.isError || examples.isError) && (
        <p className="labError" role="alert">
          {error instanceof ApiError && error.status === 409
            ? '进度已变化，请从历史报告重新加载。'
            : error instanceof ApiError && error.status === 400
              ? '请检查时间、预期和触发事件是否与流程匹配。'
              : '仿真数据读取失败，请检查连接与权限。'}
        </p>
      )}
      {invalid && <p className="labError">请先校验并修复画布，再开始新仿真。</p>}
      {sample && (
        <div className="labStatus" aria-live="polite">
          <b
            className={
              run?.assertions?.some((a) => a.differences.length) ? 'labBad' : 'labGood'
            }
          >
            {run ? score(run) : '待确认 · ' + events.length + ' 个事件'}
          </b>
          {plan && (
            <span>
              {plan.origin} · {sample.expected?.length} 笔预期
              {plan.adjusted && ' · 已人工调整'}
            </span>
          )}
          {!!risks.length && run && (
            <button
              className="riskLink"
              title="依次定位风险订单"
              onClick={() => {
                const next =
                  risks[(risks.findIndex((a) => a.eventId === eventId) + 1) % risks.length]!
                show(run, next.eventId, next.differences[0]?.nodeId)
              }}
            >
              {risks.length} 笔风险
            </button>
          )}
          {previous && <span>上轮 {score(previous)}</span>}
          {historical && <strong>只读回放</strong>}
          {different && <span className="labBad">画布与本轮快照不同</span>}
          {run && (
            <span>
              发券 {issued.length} 张 ·{' '}
              {run.state.inventory
                .map((i) => i.template + ' 剩余 ' + i.remaining + ' 张')
                .join('，') || '无券模板'}
            </span>
          )}
          <span>上海时间 {stamp(now)}</span>
          {pending.length > 0 && (
            <span>等待至 {stamp(Math.min(...pending.map((j) => j.readyAt)))}</span>
          )}
          {!historical && (
            <>
              <input
                aria-label="推进至上海时间"
                type="datetime-local"
                step="1"
                min={localTime(now)}
                value={target || localTime(now)}
                onChange={(e) => setTarget(e.target.value)}
              />
              <button
                disabled={
                  locked ||
                  (!run && invalid) ||
                  !Number.isFinite(at) ||
                  at < now ||
                  (!!run?.done && at === now)
                }
                onClick={() => act({ mode: 'until', at: new Date(at).toISOString() })}
              >
                推进至
              </button>
            </>
          )}
        </div>
      )}
      <div className="labGrid">
        <div className="labOrders">
          <div className="labRow labHead">
            <span>事件 / 用户</span>
            <span>独立预期</span>
            <span>实际结果</span>
            <span>核对与定位</span>
          </div>
          {events.map((e, index) => {
            const expectation = sample?.expected?.find((x) => x.eventId === e.eventId)
            const result = run?.assertions?.find((a) => a.eventId === e.eventId)
            const diff = result?.differences[0]
            const job = run?.state.jobs.find((j) => j.eventId === e.eventId)
            const receipt = e.type === 'order.paid' ? e.orderId : e.eventId
            const old = previous?.assertions?.find((a) => a.eventId === e.eventId)
            return (
              <button
                className="labRow"
                key={e.eventId}
                ref={e.eventId === eventId ? selectedRow : undefined}
                aria-pressed={e.eventId === eventId}
                onClick={() => (run ? show(run, e.eventId, diff?.nodeId) : setEvent(e.eventId))}
              >
                <span>
                  <b>{receipt}</b> · {e.userId}
                  <small title={stamp(e.occurredAt)}>
                    {stamp(e.occurredAt).split(' ')[0]} ·{' '}
                    {e.type === 'order.paid'
                      ? '实付 ¥' + e.paidAmountFen / 100
                      : e.type === 'manual'
                        ? '手动触发'
                        : e.type === 'user.login'
                          ? '登录'
                          : '注册'}
                  </small>
                </span>
                <span>
                  {expectation ? benefits(expectation) : '—'}
                  {expectation && plan && (
                    <small>
                      {plan.adjusted && '原始设计 · '}
                      {plan.purposes[e.eventId]}
                    </small>
                  )}
                </span>
                <span>
                  {result
                    ? benefits(result.actual)
                    : (job?.reason ?? (job?.error ? '执行失败' : '—'))}
                  {old && <small>上轮 {benefits(old.actual)}</small>}
                </span>
                <span className={diff || job?.error ? 'labBad' : result ? 'labGood' : ''}>
                  {diff?.message ??
                    (result
                      ? '符合预期'
                      : job?.error
                        ? '节点失败'
                        : job?.nodeId
                          ? '执行中'
                          : job
                            ? run?.done
                              ? '未设置预期'
                              : '待核对'
                            : run && index < run.state.cursor
                              ? '已写入'
                              : '待执行')}
                </span>
              </button>
            )
          })}
        </div>
        {!run ? (
          <div className="labGuide">
            <h3>{plan ? '核对候选场景与预期' : '确认事件和独立预期'}</h3>
            {plan ? (
              <p>{plan.brief}</p>
            ) : (
              choice !== -1 && (
                <p>当前为预置示例。点击「智能生成用例」按本活动的原文检查风险。</p>
              )
            )}
            <p>
              每轮使用当前画布的独立副本，初始库存每种券 {sample?.initialState.openingStock}{' '}
              张。同轮共享领券历史。AI 节点使用预置输出。
            </p>
            <p>选择「单步」逐个查看节点，或一次运行全部事件。</p>
            {selected && <pre>{pretty({ 事件: selected, 预期: wanted })}</pre>}
          </div>
        ) : (
          <>
            <div className="labSteps">
              <div className="labHead">
                节点轨迹 · {eventId} <span>{steps.length} 步</span>
              </div>
              {steps.map((s, i) => (
                <button
                  key={s.nodeId}
                  aria-pressed={position === i}
                  onClick={() => chooseStep(i)}
                >
                  <i>{i + 1}</i>
                  {registry[s.type].label}
                  <small>
                    {s.port === 'yes'
                      ? '是'
                      : s.port === 'no'
                        ? '否'
                        : (s.outcome ?? (s.error ? '失败' : ''))}
                  </small>
                </button>
              ))}
              {!steps.length && <p>该事件暂时没有节点轨迹。</p>}
            </div>
            <div className="labDetails" key={eventId + '/' + position}>
              <div className="labHead">
                {current ? registry[current.type].label : '事件详情'}
                <span />
                <button
                  aria-label="回放上一步"
                  disabled={!position}
                  onClick={() => chooseStep(position - 1)}
                >
                  <ChevronLeft size={16} />
                </button>
                <button
                  aria-label="回放下一步"
                  disabled={position + 1 >= steps.length}
                  onClick={() => chooseStep(position + 1)}
                >
                  <ChevronRight size={16} />
                </button>
              </div>
              {assertion?.differences.map((d) => (
                <button
                  key={d.field}
                  className="labBad"
                  onClick={() => show(run, eventId, d.nodeId)}
                >
                  {d.message} → {d.nodeId}
                </button>
              ))}
              {current && (
                <p>
                  {stamp(current.at)} · {current.nodeId}
                  {current.wake && ' · 唤醒 ' + stamp(current.wake)}
                </p>
              )}
              <pre>
                {pretty(
                  current
                    ? {
                        节点配置: snapshot?.config,
                        输入变量: current.variables,
                        输出: current.output,
                        结果: current.outcome,
                        错误: current.error,
                      }
                    : selected,
                )}
              </pre>
              <details>
                <summary>核对预期与实际流水</summary>
                <pre>
                  {pretty({
                    事件: selected,
                    预期: wanted,
                    实际: assertion?.actual,
                    流水: run.state.actions.filter((a) => a.eventId === eventId),
                  })}
                </pre>
              </details>
            </div>
          </>
        )}
      </div>
      {generating && (
        <Preflight
          workflowId={workflowId}
          revision={revision}
          document={document}
          brief={reviewBrief || brief}
          initial={plan}
          close={() => setGenerating(false)}
          useSample={(p) => {
            setCustom({ sample: p.sample, plan: p, brief: p.brief })
            reset(-1)
            setGenerating(false)
          }}
        />
      )}
      {editing !== undefined && (
        <Dialog title="编辑仿真用例" close={() => setEditing(undefined)}>
          <p>
            金额单位为分，时间须带时区。修改事件时请独立核对 expected。移除 expected
            可只调试流程。
          </p>
          <textarea
            aria-label="仿真用例 JSON"
            spellCheck={false}
            value={editing}
            onChange={(e) => setEditing(e.target.value)}
          />
          {editError && (
            <p role="alert" className="labBad">
              {editError}
            </p>
          )}
          <div className="actions">
            <button className="secondary" onClick={() => setEditing(undefined)}>
              取消
            </button>
            <button
              className="primary"
              onClick={() => {
                try {
                  const parsed = simulationExample.safeParse(JSON.parse(editing))
                  if (!parsed.success) {
                    const issue = parsed.error.issues[0]!
                    setEditError(issue.path.join('.') + ' · ' + issue.message)
                    return
                  }
                  const unchanged =
                    plan && pretty(simulationExample.parse(plan.sample)) === pretty(parsed.data)
                  setCustom({
                    sample: parsed.data,
                    plan: unchanged ? plan : undefined,
                    brief: reviewBrief,
                  })
                  reset(-1)
                  setEditing(undefined)
                } catch {
                  setEditError('请检查 JSON 格式')
                }
              }}
            >
              使用此用例
            </button>
          </div>
        </Dialog>
      )}
    </section>
  )
}
