import { useState, type CSSProperties } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowRight,
  Clock3,
  FlaskConical,
  GitBranch,
  Layers3,
  Play,
  RefreshCcw,
  Ticket,
  UserRoundPlus,
  Sparkles,
  AlarmClock,
  ShieldCheck,
} from 'lucide-react'
import type {
  Profile,
  Scene,
  SceneAction,
  SceneProgress,
  ScenarioCard,
  ScenarioCode,
} from '@flowpilot/contracts'
import { api, ApiError } from '../api'
import { Brand } from '../brand'
import { Replay, HistoryLink } from './history'
import { CopyDraft } from './copy'
import { Reset } from './reset'
import { Reward } from './reward'
import { Levels } from './levels'
import { Report } from './report'
import './scenes.css'
const styles = {
  S01: [UserRoundPlus, '#127960', '#e3f6ed'],
  S02: [Layers3, '#2364bb', '#e7f0ff'],
  S03: [Ticket, '#ac561b', '#fff0dd'],
  S04: [AlarmClock, '#9d4279', '#fbeaf4'],
  S05: [Sparkles, '#5848ed', '#edeaff'],
  S06: [RefreshCcw, '#176e89', '#e0f5fa'],
} as const
function Icon({ code }: { code: ScenarioCode }) {
  const [Shape, color, background] = styles[code]
  return (
    <span className="scIcon" style={{ color, background }}>
      <Shape size={23} />
    </span>
  )
}
const go = (id = '') => (location.hash = '/scenarios' + (id ? '/' + id : ''))
const root = '/scenario-sessions'
function stamp(s: SceneProgress) {
  return {
    generation: s.generation,
    revision: s.revision,
    runId: s.runId,
    key: crypto.randomUUID(),
  }
}
type Who = { user?: Profile }
export default function Scenarios({ route, user }: Who & { route: string }) {
  const id = route.split('/')[2]
  return (
    <main className="sc">
      <header className="scTop">
        <div>
          <Brand />
          <span className="scDivider" />
          <button onClick={() => go()}>
            <FlaskConical size={17} />
            测试场景中心
          </button>
        </div>
        <button className="scBtn" onClick={() => (location.hash = user ? '' : '/login')}>
          {user ? '返回工作台' : '登录工作台'}
          <ArrowRight size={16} />
        </button>
      </header>
      <div className="scBody">
        {id === 'import' && user ? (
          <CopyDraft user={user} />
        ) : id ? (
          <Lab key={id} id={id} user={user} />
        ) : (
          <Home user={user} />
        )}
      </div>
    </main>
  )
}
function Home({ user }: Who) {
  const query = useQuery({
    queryKey: ['scenes', user?.id],
    queryFn: async () => {
      const cards: ScenarioCard[] = await api('/scenarios')
      const mine: SceneProgress[] = await api(root)
      return { cards, mine }
    },
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  const start = useMutation({
    mutationFn: async (c: ScenarioCard) =>
      api('/scenarios/' + c.code + '/sessions', {
        version: c.version,
        key: crypto.randomUUID(),
      }),
    onSuccess: (s) => go(s.id),
  })
  const reset = useMutation({
    mutationFn: (sessions: SceneProgress[]) =>
      api(root + '/reset-mine', { key: crypto.randomUUID(), confirm: true, sessions }),
    onSuccess: async () => {
      await query.refetch()
    },
  })
  if (query.isError) return <Failure reload={query.refetch} />
  if (!query.data) return <p role="status">正在准备场景…</p>
  const { cards, mine } = query.data
  function enter(c: ScenarioCard) {
    const s = mine.find((s) => s.code === c.code)
    if (s) go(s.id)
    else start.mutate(c)
  }
  const busy = start.isPending || reset.isPending
  const focus = cards.find((c) => c.code === 'S05')!
  return (
    <>
      <section className="scHero">
        <div>
          <span className="scKicker">
            <Sparkles size={15} /> 推荐体验 · S05
          </span>
          <h1>两张券，发对人了吗？</h1>
          <p>
            跑一遍会员满额礼的五笔订单。找出漏发和多发，
            <br />
            再用同一批订单验证修复结果。
          </p>
          <button className="primary" disabled={busy} onClick={() => enter(focus)}>
            {mine.some((s) => s.code === 'S05' && s.runId) ? '继续 AI 纠错' : '体验 AI 纠错'}
            <ArrowRight size={17} />
          </button>
        </div>
        <div className="scDiagram" aria-hidden="true">
          <svg viewBox="0 0 400 172" fill="none">
            <path
              d="M120 86 H169 V40 Q169 30 179 30 H243 M169 86 V132 Q169 142 179 142 H243"
              stroke="#9386ec"
              strokeWidth="2"
              strokeDasharray="5 4"
            />
            <circle cx="169" cy="86" r="5" fill="#7062e5" />
          </svg>
          <span>
            <GitBranch />
            会员满额礼
          </span>
          <span>
            <Ticket />
            O03 · ¥100
          </span>
          <span>
            <Ticket />
            O05 · ¥120
          </span>
        </div>
      </section>
      <div className="scHeading">
        <h2>
          全部场景 <small>06</small>
        </h2>
        {!!mine.length && (
          <Reset
            all
            names={mine.map(
              (m) => m.code + ' · ' + cards.find((c) => c.code === m.code)!.title,
            )}
            busy={reset.isPending || start.isPending}
            confirm={() => reset.mutate(mine)}
          />
        )}
        <span>
          <ShieldCheck size={16} />
          {user ? user.displayName : '访客'} · 独立沙箱 · 闲置 24 小时后过期
        </span>
      </div>
      {reset.isError && (
        <Failure
          error={reset.error}
          reload={() => {
            reset.reset()
            void query.refetch()
          }}
        />
      )}
      {reset.isSuccess && (
        <p className="scNotice" role="status">
          已重置 {reset.data.reset} 个场景，其他数据保持不变。
        </p>
      )}
      {start.isError && <Failure error={start.error} reload={() => start.reset()} />}
      <div className="scCards">
        {cards.map((c) => {
          const saved = mine.find((s) => s.code === c.code)
          return (
            <button
              className="scTile"
              key={c.code}
              disabled={busy}
              onClick={() => enter(c)}
              style={{ '--tone': styles[c.code][1] } as CSSProperties}
            >
              <span>
                <Icon code={c.code} />
                <strong>{c.title}</strong>
                <small>{c.code}</small>
              </span>
              <p>{c.goal}</p>
              <span className="scFoot">
                {c.data}
                <b>
                  {saved?.runId ? '继续' : '开始'}
                  <ArrowRight size={14} />
                </b>
              </span>
            </button>
          )
        })}
      </div>
    </>
  )
}
function Failure({ error, reload }: { error?: unknown; reload: () => void }) {
  const status = error instanceof ApiError ? error.status : 0
  const expired = status === 410 || status === 404
  return (
    <div className="scIssue" role="alert">
      {expired
        ? '体验已过期或不可访问，请从场景目录重新开始。'
        : status === 409
          ? '进度已变化，请重新载入当前场景。'
          : status === 429
            ? '体验请求较多，请稍后重试。新建访客副本每分钟最多 12 次，场景同时运行上限为 4。'
            : '操作未完成，请检查连接或重新载入。'}
      <button className="scBtn" onClick={expired ? () => go() : () => reload()}>
        {expired ? '返回全部场景' : '重新载入'}
      </button>
    </div>
  )
}
function Lab({ id, user }: { id: string } & Who) {
  const [replay, show] = useState('')
  const path = root + '/' + id
  const [local, setLocal] = useState<Scene>()
  const q = useQuery<Scene>({
    queryKey: ['scene', id, user?.id],
    queryFn: () => api(path),
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  const change = useMutation({
    mutationFn: ({ route, body }: { route: string; body: object }): Promise<Scene> =>
      api(path + route, body),
    onSuccess: setLocal,
  })
  const s = local ?? q.data
  function reload() {
    change.reset()
    setLocal(undefined)
    void q.refetch()
  }
  if (q.isError) return <Failure error={q.error} reload={reload} />
  if (!s) return <p>正在恢复进度…</p>
  if (replay) return <Replay scene={s} id={replay} back={() => show('')} />
  const card = s.seed.card,
    r = s.current
  const busy = change.isPending
  const act = (command: SceneAction) =>
    change.mutate({ route: '/runs', body: { ...stamp(s), command } })
  const passed = r?.assertions?.filter((x) => !x.differences.length).length ?? 0
  const changed =
    r && JSON.stringify(r.definitionSnapshot) !== JSON.stringify(s.draft.definition)
  const step =
    s.code === 'S05' && r
      ? s.correction
        ? 1
        : changed
          ? 2
          : passed === 5
            ? 3
            : 1
      : (r?.meta.step ?? 0)
  const modified =
    JSON.stringify(s.draft.definition) !== JSON.stringify(s.seed.original.definition)
  const steps =
    r?.meta.mode === 'scheduled'
      ? ['到达次日 09:59:59', '推进到 10:00:00']
      : r?.meta.mode === 'lastTwo'
        ? card.steps.slice(-2)
        : card.steps
  const start = Date.parse(s.seed.sample.initialState.startAt)
  const now = r?.state.now ?? start
  return (
    <>
      <button className="scBack" onClick={() => go()}>
        <ArrowLeft size={16} />
        全部场景
      </button>
      <div className="scTitle">
        <Icon code={s.code} />
        <h1>{card.title}</h1>
        <small>
          {s.code} · V{card.version}
        </small>
        <Reset
          names={[s.code + ' · ' + card.title]}
          busy={busy}
          confirm={() =>
            change.mutate({ route: '/reset', body: { ...stamp(s), confirm: true } })
          }
        />
      </div>
      <p className="scGoal">{card.goal}</p>
      {change.isError && <Failure error={change.error} reload={reload} />}
      <div className="scLayout">
        <aside>
          <section className="scBox">
            <h2>
              操作引导{' '}
              <small>
                {step} / {steps.length}
              </small>
            </h2>
            <p>{card.data}</p>
            <ol className="scSteps">
              {steps.map((v, i) => (
                <li key={v} data-state={i < step ? 'done' : i === step ? 'next' : ''}>
                  <b>{i < step ? '✓' : i + 1}</b>
                  {v}
                </li>
              ))}
            </ol>
            {s.code === 'S02' ? (
              <Levels key={s.generation} scene={s} act={act} busy={busy} />
            ) : (
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  act(!r || r.done ? { action: 'start', mode: 'normal' } : { action: 'next' })
                }
              >
                <Play size={15} />
                {r?.done
                  ? s.code === 'S05'
                    ? '重新运行五笔订单'
                    : '从头分步运行'
                  : (steps[step] ?? '继续运行')}
              </button>
            )}
            {s.code === 'S01' && (
              <>
                {r?.done && r.meta.mode === 'normal' && (
                  <button
                    className="scBtn"
                    disabled={busy}
                    onClick={() => act({ action: 'tomorrow' })}
                  >
                    再推进 24 小时
                  </button>
                )}
                <button
                  className="scBtn"
                  disabled={busy}
                  onClick={() => act({ action: 'start', mode: 'scheduled' })}
                >
                  加练 · 次日定时提醒
                </button>
                {r?.meta.mode === 'scheduled' && (
                  <p>独立加练，不更改新人流程。次日 10 点整发送一条模拟短信。</p>
                )}
              </>
            )}
            {s.code === 'S06' && (
              <button
                className="scBtn"
                disabled={busy}
                onClick={() => act({ action: 'start', mode: 'exhaust' })}
              >
                模拟重试耗尽
              </button>
            )}
            {steps.length > 1 && s.code !== 'S05' && (
              <button className="scBtn" disabled={busy} onClick={() => act({ action: 'all' })}>
                {r ? '重新运行全部' : '一键运行全部'}
              </button>
            )}
            {s.code === 'S03' && (
              <button
                className="scBtn"
                disabled={busy}
                onClick={() => act({ action: 'start', mode: 'lastTwo' })}
              >
                仅从 O04 开始
              </button>
            )}
            {s.code === 'S05' && (
              <div className="scHint">
                {!r
                  ? '先运行错版。两张券未必都发对了人。'
                  : s.correction
                    ? '选择偏差行定位节点，再手动修正或确认预置建议。'
                    : passed === 5 && !changed
                      ? '五笔全对。打开历史报告，对照首轮路径。'
                      : '副本待复测。使用相同订单再次运行。'}
              </div>
            )}
            {r?.done && (s.code === 'S01' || s.code === 'S04') && (
              <button
                className="scBtn"
                disabled={busy}
                onClick={() => act({ action: 'variant', alternate: !modified })}
              >
                {modified
                  ? '恢复原配置并重跑'
                  : s.code === 'S01'
                    ? '改为赠送 50 分并重跑'
                    : '改为满 30 天触达并重跑'}
              </button>
            )}
            <h3>完成条件</h3>
            <p>
              {r?.meta.mode === 'scheduled'
                ? '09:59:59 无提醒，10:00:00 恰好一条。'
                : card.result}
            </p>
          </section>
          {r && (
            <HistoryLink
              scene={s}
              key={s.runId}
              open={(id) => {
                show(id)
                window.scrollTo(0, 0)
              }}
            />
          )}
          <CopyDraft scene={s} user={user} busy={busy} />
        </aside>
        <div className="scResults">
          <section className="scStats scBox">
            <div>
              <small>
                <Clock3 size={15} />
                虚拟时间 · 北京
              </small>
              <b>
                {new Date(now).toLocaleString('zh-CN', {
                  timeZone: 'Asia/Shanghai',
                  hour12: false,
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </b>
            </div>
            <div>
              <small>本轮券库存</small>
              <b>
                {r?.meta.mode === 'scheduled'
                  ? '—'
                  : (r?.state.inventory[0]?.remaining ??
                      s.seed.sample.initialState.openingStock) + ' 张'}
              </b>
            </div>
            <div>
              <small>第 {s.history.length} 轮 · 符合预期</small>
              <b>
                {r?.assertions ? passed + ' / ' + r.assertions.length : r ? '进行中' : '待运行'}
              </b>
            </div>
          </section>
          {(s.code === 'S05' || s.code === 'S03') && (
            <Reward
              key={s.generation + ':' + s.runId + ':' + (s.correction ? 'advice' : 'plain')}
              s={s}
              busy={busy}
              edit={(decision) =>
                change.mutate({ route: '/reward', body: { ...stamp(s), decision } })
              }
              repeat={() => act({ action: 'repeat', eventId: 'E-O03' })}
            />
          )}
          <Report key={s.generation + ':' + s.runId + ':' + r?.version} scene={s} run={r} />
        </div>
      </div>
    </>
  )
}
