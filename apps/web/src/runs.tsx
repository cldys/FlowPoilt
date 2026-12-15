import { useEffect, useState } from 'react'
import { useQuery, useMutation } from '@tanstack/react-query'
import {
  ArrowLeft,
  ChevronRight,
  ChevronLeft,
  Play,
  Activity,
  RefreshCw,
  RotateCcw,
  Clock3,
  Ticket,
  Coins,
  MessageSquareText,
  CheckCircle2,
  AlertCircle,
  Radio,
  Search,
} from 'lucide-react'
import {
  demoSchema,
  detailSchema,
  draftSchema,
  executionDetail,
  type DemoOrder,
  executionSummary,
  registry,
  validateGraph,
  type ExecutionSummary,
  type ExecutionDetail,
  type NodeType,
} from '@flowpilot/contracts'
import { api, ApiError, queryClient } from './api'
import './runs.css'

const labels = {
  READY: '执行中',
  SUCCEEDED: '已完成',
  WAITING: '等待中',
  FAILED: '执行失败',
  RETRYING: '等待重试',
  CANCELLED: '已取消',
}
const terminal = (s: ExecutionSummary['status']) =>
  ['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(s)
const stamp = (v: string) =>
  new Date(v).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
const nav = (suffix = '') => (location.hash = '/executions' + suffix)
const nodeName = (type: string) => registry[type as NodeType]?.label ?? type
const message = (e: Error | null) =>
  e instanceof ApiError && e.status === 400
    ? '请检查触发条件、用户和事件编号'
    : e instanceof ApiError
      ? e.message
      : '读取失败，请稍后重试'
function Badge({ state }: { state: ExecutionSummary['status'] }) {
  return <span className={'runBadge ' + state}>{labels[state]}</span>
}
function Back() {
  return (
    <button className="runLink" onClick={() => nav()}>
      <ArrowLeft size={15} />
      执行中心
    </button>
  )
}
export default function Runs({ user, route }: { user: string; route: string }) {
  const [, , key, id, revision] = route.split('/')
  return (
    <div className="runs">
      {key === 'new' || key === 'published' ? (
        <Start user={user} initial={id} revision={revision} published={key === 'published'} />
      ) : key && /^[a-f0-9-]{36}$/.test(key) ? (
        <Details user={user} id={key} />
      ) : (
        <Overview user={user} />
      )}
    </div>
  )
}
function Overview({ user }: { user: string }) {
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [activity, setActivity] = useState('')
  const [revision, setRevision] = useState('')
  const [source, setSource] = useState('')
  const list = useQuery({
    queryKey: ['drafts', user],
    queryFn: async () => draftSchema.array().parse(await api('/workflows')),
  })
  const params = new URLSearchParams()
  if (activity) params.set('workflowId', activity)
  if (revision) params.set('revision', revision)
  if (source) params.set('source', source)
  const runs = useQuery({
    queryKey: ['runs', user, activity, revision, source],
    queryFn: async () => executionSummary.array().parse(await api('/executions?' + params)),
    refetchInterval: 4000,
  })
  const rows = runs.data ?? []
  const visible = rows.filter(
    (r) =>
      (!status || status === r.status) &&
      [r.title, r.userId, r.eventId, r.orderId ?? '', r.id].some((v) =>
        v.toLowerCase().includes(query.toLowerCase().trim()),
      ),
  )
  return (
    <>
      <div className="pageTitle">
        <div>
          <h1>执行中心</h1>
          <p>筛选后最近 100 条记录 · 仅使用个人模拟数据</p>
        </div>
        <div className="runButtons">
          <button className="secondary" onClick={() => nav('/published')}>
            <Radio size={16} />
            发送演示事件
          </button>
          <button className="primary" onClick={() => nav('/new')}>
            <Play size={16} />
            新建测试
          </button>
        </div>
      </div>
      <div className="runFilters">
        <select
          aria-label="筛选活动"
          value={activity}
          onChange={(e) => setActivity(e.target.value)}
        >
          <option value="">全部活动</option>
          {list.data?.map((d) => (
            <option key={d.id} value={d.id}>
              {d.title} · {d.id.slice(0, 6)}
            </option>
          ))}
        </select>
        <input
          className="versionFilter"
          aria-label="筛选修订"
          placeholder="修订号"
          inputMode="numeric"
          value={revision}
          onChange={(e) => {
            const v = e.target.value
            if (!v || (/^[1-9]\d{0,9}$/.test(v) && Number(v) <= 2147483647)) setRevision(v)
          }}
        />
        <select
          aria-label="筛选来源"
          value={source}
          onChange={(e) => setSource(e.target.value)}
        >
          <option value="">全部来源</option>
          <option value="published">发布演示</option>
          <option value="test">测试执行</option>
        </select>
        <div className="field">
          <Search size={16} />
          <input
            aria-label="搜索执行"
            placeholder="流程、用户或事件编号"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <select
          aria-label="筛选执行状态"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">全部状态</option>
          {Object.entries(labels).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <button className="runLink" onClick={() => void runs.refetch()}>
          <RefreshCw size={15} />
          刷新
        </button>
      </div>
      {runs.data && (
        <p className="runCount">
          当前结果 {visible.length} 笔 · 成功发券 {visible.reduce((n, r) => n + r.issued, 0)} 张
        </p>
      )}
      <section className="list">
        {runs.isPending ? (
          <p className="empty">正在加载…</p>
        ) : runs.isError ? (
          <p className="empty">{message(runs.error)}</p>
        ) : !visible.length ? (
          <div className="empty">
            <Activity size={26} />
            <b>{rows.length ? '没有符合条件的执行' : '还没有执行记录'}</b>
            <p>保存一份有效流程后，选择模拟用户启动测试。</p>
          </div>
        ) : (
          visible.map((r) => (
            <button key={r.id} className="row" onClick={() => nav('/' + r.id)}>
              <span className="itemIcon">
                <Activity size={17} />
              </span>
              <div className="info">
                <b>{r.title}</b>
                <p>
                  {r.source === 'published' ? '发布演示' : '测试执行'} · 修订 {r.revision} ·{' '}
                  {r.userId} · {r.orderId ?? r.eventId} ·{' '}
                  {r.issued ? '已发 ' + r.issued + ' 张券' : r.reason}
                </p>
              </div>
              <time>{stamp(r.createdAt)}</time>
              <Badge state={r.status} />
              <ChevronRight size={16} />
            </button>
          ))
        )}
      </section>
    </>
  )
}
function Start({
  user,
  initial,
  revision,
  published,
}: {
  published: boolean
  user: string
  initial?: string
  revision?: string
}) {
  const [choice, setChoice] = useState(initial ?? '')
  const [customer, setCustomer] = useState('U03')
  const [amount, setAmount] = useState('100.00')
  const [eventId, setEvent] = useState(() => crypto.randomUUID() as string)
  const [fault, setFault] = useState('')
  const [example, setExample] = useState('')
  type Sample = DemoOrder & { eventId: string; occurredAt: string }
  const examples = useQuery({
    queryKey: ['paymentExamples'],
    enabled: published,
    queryFn: async () => (await api('/demo/payment-examples')) as Sample[],
  })
  const sample = examples.data?.find((s) => s.eventId === example)
  const list = useQuery({
    queryKey: ['drafts', user],
    queryFn: async () => draftSchema.array().parse(await api('/workflows')),
  })
  const demo = useQuery({
    queryKey: ['demo', user],
    queryFn: async () => demoSchema.parse(await api('/demo')),
    gcTime: 0,
  })
  const candidates = list.data?.filter((d) => !published || d.publishedRevision)
  const target = choice ? candidates?.find((d) => d.id === choice) : candidates?.[0]
  const id = target?.id
  const pinned = published
    ? target?.publishedRevision?.toString()
    : id === initial
      ? revision
      : undefined
  const unavailable =
    !!choice &&
    !!list.data &&
    (!id || (!published && choice === initial && !/^[1-9]\d{0,9}$/.test(revision ?? '')))
  const draft = useQuery({
    queryKey: ['testFlow', user, id, pinned],
    enabled: !!id && !unavailable,
    gcTime: 0,
    queryFn: async () =>
      detailSchema.parse(await api('/workflows/' + id + (pinned ? '/versions/' + pinned : ''))),
  })
  const flow = unavailable ? undefined : draft.data
  const graph = flow?.document.definition
  const issues = graph ? validateGraph(graph) : []
  const trigger = graph?.nodes.find((n) => registry[n.type].group === '触发')?.type
  const valid =
    !!flow &&
    !issues.length &&
    !!trigger &&
    /^[A-Za-z0-9_-]{1,80}$/.test(eventId) &&
    (trigger !== 'paid' ||
      (/^\d{1,8}(\.\d{1,2})?$/.test(amount) && Number(amount) <= 21474836.47))
  const start = useMutation({
    mutationFn: async () => {
      const payload = {
        workflowId: flow!.id,
        revision: published ? undefined : flow!.revision,
        eventId,
        userId: customer,
        fault: published ? undefined : fault || undefined,
        occurredAt: trigger === 'paid' ? sample?.occurredAt : undefined,
      }
      if (trigger === 'manual')
        return api(published ? '/published-events' : '/executions', {
          ...payload,
          type: 'manual',
        })
      return api(
        published ? '/published-events' : '/events',
        trigger === 'register'
          ? { ...payload, type: 'user.registered' }
          : {
              ...payload,
              type: 'order.paid',
              orderId: sample?.orderId ?? eventId,
              paidAmountFen: Math.round(Number(amount) * 100),
            },
      )
    },
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ['runs', user] })
      nav('/' + r.id)
    },
  })
  const selected = demo.data?.customers.find((u) => u.userId === customer)
  return (
    <>
      <Back />
      <div className="pageTitle">
        <div>
          <h1>{published ? '发送演示事件' : '新建测试'}</h1>
          <p>
            {published
              ? '按事件到达时生效的版本执行，仅写入个人模拟账本。'
              : '固定所选修订，积分、发券与短信仅写入个人模拟账本。'}
          </p>
        </div>
      </div>
      <div className="runGrid">
        <form
          className="runPanel"
          onSubmit={(e) => {
            e.preventDefault()
            if (valid && !start.isPending) start.mutate()
          }}
        >
          <h2>触发设置</h2>
          <label>
            {published ? '已发布活动' : '流程草稿'}
            <select
              value={id ?? ''}
              onChange={(e) => {
                setChoice(e.target.value)
                setFault('')
                setExample('')
                setEvent(crypto.randomUUID())
              }}
            >
              {unavailable && !id && (
                <option value="" disabled>
                  {published ? '请选择已发布活动' : '请选择流程草稿'}
                </option>
              )}
              {candidates?.map((d) => (
                <option key={d.id} value={d.id}>
                  {published ? d.publishedTitle : d.title} · 修订{' '}
                  {published
                    ? d.publishedRevision
                    : d.id === id && pinned
                      ? pinned
                      : d.revision}
                </option>
              ))}
            </select>
          </label>
          {unavailable && <p role="alert">指定的草稿或修订不可用，请重新选择流程。</p>}
          {candidates?.length === 0 && (
            <p>
              {published
                ? '请在审批中心发布获批版本后再发送事件。'
                : '请先在工作台保存一份草稿。'}
            </p>
          )}
          {published && trigger === 'paid' && (
            <label>
              订单样例
              <select
                value={example}
                onChange={(e) => {
                  const s = examples.data?.find((s) => s.eventId === e.target.value)
                  setExample(e.target.value)
                  setEvent(s?.eventId ?? crypto.randomUUID())
                  if (s) {
                    setCustomer(s.userId)
                    setAmount((s.paidAmountFen / 100).toFixed(2))
                  }
                }}
              >
                <option value="">自定义订单</option>
                {examples.data?.map((s) => (
                  <option key={s.eventId} value={s.eventId}>
                    {s.orderId} · {s.userId} · ¥{(s.paidAmountFen / 100).toFixed(2)}
                  </option>
                ))}
              </select>
              {sample && <small>事件时间 · {stamp(sample.occurredAt)}（上海）</small>}
            </label>
          )}
          <label>
            模拟用户
            <select
              disabled={!!sample}
              value={customer}
              onChange={(e) => setCustomer(e.target.value)}
            >
              {demo.data?.customers.map((u) => (
                <option key={u.userId} value={u.userId}>
                  {u.userId} · {u.name} · {u.isMember ? 'LV' + u.level : '非会员'}
                </option>
              ))}
            </select>
          </label>
          {trigger === 'paid' && (
            <label>
              实付金额（元）
              <input
                disabled={!!sample}
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
          )}
          <label>
            事件编号{trigger === 'paid' && !sample ? '（同时用作订单编号）' : ''}
            <input
              disabled={!!sample}
              maxLength={80}
              value={eventId}
              onChange={(e) => setEvent(e.target.value)}
            />
          </label>
          {!published && (
            <label>
              模拟故障
              <select value={fault} onChange={(e) => setFault(e.target.value)}>
                <option value="">无故障</option>
                {graph?.nodes.some((n) => n.type === 'coupon') && (
                  <option value="coupon-response-lost">发券入账后响应丢失</option>
                )}
                {graph?.nodes.some((n) => n.type === 'points') && (
                  <>
                    <option value="points-timeout">积分首次超时</option>
                    <option value="points-down">积分持续超时</option>
                  </>
                )}
              </select>
            </label>
          )}
          {(list.error || demo.error || draft.error || start.error) && (
            <p role="alert">
              {message(start.error ?? draft.error ?? list.error ?? demo.error)}
            </p>
          )}
          {issues.length > 0 && <p role="alert">请先修复流程 · {issues[0]?.message}</p>}
          <div className="actions">
            {flow && (
              <button
                type="button"
                className="secondary"
                onClick={() => (location.hash = '/workflows/' + flow.id)}
              >
                打开画布
              </button>
            )}
            <button
              className="primary"
              type="submit"
              disabled={!selected || !valid || start.isPending}
            >
              <Play size={15} />
              {published ? '发送事件' : '启动执行'}
            </button>
          </div>
        </form>
        <section className="runPanel">
          <h2>{published ? '发布快照' : '测试快照'}</h2>
          <p>{flow?.brief || '暂无活动规则'}</p>
          <dl>
            <dt>触发节点</dt>
            <dd>{trigger ? nodeName(trigger) : '未配置'}</dd>
            <dt>流程节点</dt>
            <dd>{graph?.nodes.length ?? 0} 个</dd>
            <dt>当前积分</dt>
            <dd>{selected?.points ?? 0}</dd>
            {[
              ...new Set(
                graph?.nodes.flatMap((n) => (n.type === 'coupon' ? [n.config.template] : [])),
              ),
            ].map((template) => (
              <div className="runPair" key={template}>
                <dt>{template}</dt>
                <dd>
                  {flow &&
                    demo.data &&
                    (published ? (
                      <span>
                        库存{' '}
                        {demo.data.inventory.find(
                          (i) => i.workflowId === id && i.template === template,
                        )?.remaining ?? 10}{' '}
                        张
                      </span>
                    ) : (
                      <Stock
                        key={flow.id + template}
                        workflowId={flow.id}
                        template={template}
                        remaining={
                          demo.data.inventory.find(
                            (i) => i.workflowId === id && i.template === template,
                          )?.remaining ?? 10
                        }
                        refresh={() => void demo.refetch()}
                      />
                    ))}
                </dd>
              </div>
            ))}
          </dl>
          <p>相同活动和事件编号将关联已有执行。修改事件内容后，请使用新的编号。</p>
          {graph?.nodes.some((n) => n.type === 'copy' || n.type === 'classify') && (
            <p>
              AI 节点默认使用预置样例。启用模型后，Worker
              将发送节点配置和所需事实，执行记录会展示调用明细。
            </p>
          )}
        </section>
      </div>
    </>
  )
}

function Stock({
  workflowId,
  template,
  remaining,
  refresh,
}: {
  workflowId: string
  template: string
  remaining: number
  refresh: () => void
}) {
  const [value, setValue] = useState<string>()
  const update = useMutation({
    mutationFn: () =>
      api('/demo/inventory', { workflowId, template, remaining: Number(value) }, 'PUT'),
    onSuccess: () => {
      refresh()
      setValue(undefined)
    },
  })
  if (value === undefined)
    return (
      <>
        库存 {remaining} 张{' '}
        <button className="stockEdit" onClick={() => setValue(String(remaining))}>
          调整
        </button>
      </>
    )
  return (
    <div className="stockChange">
      <input
        aria-label="模拟库存"
        type="number"
        min={0}
        max={1000000}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button
        className="stockEdit"
        disabled={update.isPending || !/^\d+$/.test(value) || Number(value) > 1000000}
        onClick={() => update.mutate()}
      >
        确认
      </button>
      <button onClick={() => setValue(undefined)}>取消</button>
      {update.isError && <span role="alert">调整失败</span>}
    </div>
  )
}

function Details({ id, user }: { id: string; user: string }) {
  const path = '/executions/' + id
  const [online, setOnline] = useState(navigator.onLine)
  const [cursor, setCursor] = useState<number>()
  const [orderId] = useState(() => crypto.randomUUID())
  const [orderAdded, setOrderAdded] = useState(false)
  const {
    data: run,
    error,
    refetch,
  } = useQuery({
    queryKey: ['run', user, id],
    queryFn: async () => executionDetail.parse(await api(path)),
    gcTime: 0,
  })
  const active = !!run && !terminal(run.status)
  const control = useMutation({
    mutationFn: (action: 'cancel' | 'resume' | 'order') =>
      action === 'order'
        ? api('/demo/orders', { userId: run!.userId, paidAmountFen: 10000, orderId })
        : api(path + '/' + action, {}),
    onSuccess: (_, action) => {
      if (action === 'order') setOrderAdded(true)
      setCursor(undefined)
      void refetch()
    },
    onError: () => void refetch(),
  })
  useEffect(() => {
    if (!active || !run) return
    let last = run.version
    let stream: EventSource | undefined
    const stop = () => stream?.close()
    function connect() {
      stop()
      const source = new EventSource('/api' + path + '/events?after=' + last)
      stream = source
      source.onopen = () => setOnline(true)
      source.onerror = () => {
        setOnline(false)
        void refetch()
      }
      source.onmessage = (e) => {
        const seq = Number(e.lastEventId)
        if (seq <= last) return
        last = seq
        void refetch()
      }
      source.addEventListener('complete', () => {
        source.close()
        void refetch()
      })
      source.addEventListener('revoked', () => {
        source.close()
        void refetch()
      })
    }
    function offline() {
      stop()
      setOnline(false)
    }
    if (navigator.onLine) connect()
    window.addEventListener('online', connect)
    window.addEventListener('offline', offline)
    return () => {
      stop()
      window.removeEventListener('online', connect)
      window.removeEventListener('offline', offline)
    }
  }, [active, path, refetch])
  if (!run || (error instanceof ApiError && [403, 404].includes(error.status)))
    return (
      <>
        <Back />
        <p className="empty">{error ? '无法读取此执行记录' : '正在读取…'}</p>
      </>
    )
  const selected = cursor ?? run.version
  const replay = !active && cursor !== undefined
  const step = run.steps.find((s) => s.seq === selected)
  const event = run.events.find((e) => e.seq === selected)!
  const actions = run.actions.filter((a) => !replay || a.seq <= selected)
  return (
    <>
      <Back />
      <div className="pageTitle">
        <div>
          <h1>
            {run.title} <Badge state={run.status} />
          </h1>
          <p>
            {run.source === 'published' ? '发布演示' : '测试执行'} · 修订 {run.revision} · 用户{' '}
            {run.userId} · {stamp(run.createdAt)}（上海）
          </p>
          <p style={{ overflowWrap: 'anywhere' }}>运行 ID · {run.id}</p>
          <p>
            整轮统计 · 节点重试 {run.steps.filter((s) => s.attempt > 1).length} 次 · 模型{' '}
            {run.usage.calls} 次 · 输入 {run.usage.inputTokens ?? '未知'} / 输出{' '}
            {run.usage.outputTokens ?? '未知'} Token
          </p>
        </div>
        <div className="runButtons">
          {active && (
            <span className="live">
              <Radio size={15} />
              {online ? '实时更新' : '离线，等待重连'}
            </span>
          )}
          {active && (
            <button
              className="secondary"
              disabled={control.isPending}
              onClick={() => control.mutate('cancel')}
            >
              取消执行
            </button>
          )}
          {!active && !replay && (
            <button className="secondary" onClick={() => setCursor(0)}>
              <Play size={14} />
              只读回放
            </button>
          )}
          {replay && (
            <button className="secondary" onClick={() => setCursor(undefined)}>
              退出回放
            </button>
          )}
          {run.status === 'FAILED' && !replay && (
            <button
              className="primary"
              disabled={control.isPending}
              onClick={() => control.mutate('resume')}
            >
              <RotateCcw size={15} />
              修复并恢复
            </button>
          )}
          {!active && !replay && (
            <button
              className="primary"
              onClick={() => nav('/new/' + run.workflowId + '/' + run.revision)}
            >
              再次测试
            </button>
          )}
        </div>
      </div>
      {control.isError && <p role="alert">状态已变化或操作未完成，请检查最新记录。</p>}
      {run.status === 'WAITING' && (
        <div className="runWait">
          <Clock3 size={17} />
          <span>计划唤醒 · {run.availableAt && stamp(run.availableAt)}</span>
          <button
            className="runLink"
            disabled={control.isPending || orderAdded}
            onClick={() => control.mutate('order')}
          >
            {orderAdded ? '已记录支付订单' : '为该用户模拟支付 100 元'}
          </button>
        </div>
      )}
      {replay && (
        <div className="runWait">
          <b>只读回放</b>
          <button
            aria-label="上一步"
            disabled={!selected}
            onClick={() => setCursor(selected - 1)}
          >
            <ChevronLeft size={17} />
          </button>
          <input
            aria-label="回放进度"
            type="range"
            min={0}
            max={run.version}
            value={selected}
            onChange={(e) => setCursor(Number(e.target.value))}
          />
          <span>
            {selected} / {run.version}
          </span>
          <button
            aria-label="下一步"
            disabled={selected === run.version}
            onClick={() => setCursor(selected + 1)}
          >
            <ChevronRight size={17} />
          </button>
        </div>
      )}
      <div className="runGrid">
        <section className="runPanel">
          <h2>
            执行轨迹 <small>{run.events.length} 条</small>
          </h2>
          {run.events.map((e) => (
            <Trace
              key={e.seq}
              event={e}
              names={run.steps}
              step={run.steps.find((s) => s.seq === e.seq)}
              active={selected === e.seq}
              choose={() => setCursor(e.seq)}
              future={replay && e.seq > selected}
            />
          ))}
        </section>
        <div className="runSide">
          <section className="runPanel">
            <h2>执行摘要</h2>
            <dl>
              <dt>执行编号</dt>
              <dd>{run.id}</dd>
              <dt>事件编号</dt>
              <dd>{run.eventId}</dd>
              {run.orderId && (
                <>
                  <dt>订单编号</dt>
                  <dd>{run.orderId}</dd>
                </>
              )}
              <dt>接收次数</dt>
              <dd>{run.received} 次</dd>
              <dt>{run.status === 'FAILED' ? '失败原因' : '执行结果'}</dt>
              <dd>{run.reason ?? labels[run.status]}</dd>
            </dl>
          </section>
          <section className="runPanel">
            <h2>
              模拟账本 <small>{actions.length} 条</small>
            </h2>
            {!actions.length && <p>此时还没有动作流水。</p>}
            {actions.map((a) => {
              const Icon =
                a.kind === 'coupon' ? Ticket : a.kind === 'points' ? Coins : MessageSquareText
              return (
                <div key={a.actionKey} className="receipt">
                  <Icon size={18} />
                  <div>
                    <b>
                      {a.kind === 'coupon'
                        ? a.template + ' · ¥' + Number(a.amount) / 100
                        : a.kind === 'points'
                          ? a.amount + ' 积分'
                          : '模拟短信'}
                    </b>
                    <p>
                      {a.outcome}
                      {a.message && ' · ' + a.message}
                    </p>
                  </div>
                  <time>{stamp(a.createdAt)}</time>
                </div>
              )
            })}
          </section>
          <section className="runPanel">
            <h2>
              {step ? nodeName(step.nodeType) : '事件详情'} <small>序号 {selected}</small>
            </h2>
            {step ? (
              <>
                <p>
                  {step.nodeId} · 第 {step.attempt} 次尝试 ·{' '}
                  {Math.max(0, Date.parse(step.finishedAt) - Date.parse(step.startedAt))} ms
                </p>
                {step.actionKey && <p>动作键 · {step.actionKey}</p>}
                <h3>输入</h3>
                <pre>{JSON.stringify(step.input, null, 2)}</pre>
                <h3>输出</h3>
                <pre>{JSON.stringify(step.error ?? step.output, null, 2)}</pre>
              </>
            ) : (
              <pre>{JSON.stringify(selected === 0 ? run.event : event.payload, null, 2)}</pre>
            )}
          </section>
        </div>
      </div>
    </>
  )
}

function Trace({
  names,
  event,
  step,
  active,
  choose,
  future,
}: {
  names: ExecutionDetail['steps']
  event: ExecutionDetail['events'][number]
  step?: ExecutionDetail['steps'][number]
  active: boolean
  choose: () => void
  future: boolean
}) {
  const Icon = step?.error ? AlertCircle : event.kind === 'WAITING' ? Clock3 : CheckCircle2
  const title = step
    ? nodeName(step.nodeType)
    : event.kind === 'STARTED'
      ? '接收事件'
      : event.kind === 'RESUMED'
        ? '手动恢复'
        : '取消执行'
  const output = step?.output
  const next = names.find((s) => s.nodeId === (step?.nextNode ?? event.payload.nodeId))
  const target = next ? nodeName(next.nodeType) : (step?.nextNode ?? event.payload.nodeId)
  const summary =
    step?.error ??
    (step?.port === 'yes'
      ? '是 → ' + target
      : step?.port === 'no'
        ? '否 → ' + target
        : event.kind === 'WAITING'
          ? '等待至 ' + stamp(String(event.payload.wake))
          : (event.payload.reason ?? output?.outcome ?? (step ? '下一步 · ' + target : target)))
  return (
    <button
      className={'trace' + (future ? ' future' : '')}
      aria-pressed={active}
      onClick={choose}
    >
      <Icon size={18} color={step?.error ? '#d16831' : '#149675'} />
      <span>
        <b>{title}</b>
        <small>{String(summary ?? '')}</small>
      </span>
      <time>{stamp(event.createdAt)}</time>
    </button>
  )
}
