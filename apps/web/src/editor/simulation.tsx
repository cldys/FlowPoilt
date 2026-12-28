import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { ChevronsUp, ChevronsDown, FlaskConical, X } from 'lucide-react'
import {
  sameRehearsalRules,
  type RehearsalSetSnapshot,
  type RehearsalSet,
  type RehearsalSetSummary,
  type RehearsalPage,
  type RehearsalRun,
  type RehearsalRunSummary,
  type RehearsalScene,
  type WorkflowDocument,
  type SimulationStep,
  type SimulationCommand,
} from '@flowpilot/contracts'
import { api, ApiError, queryClient } from '../api'
import { Preflight, type GeneratorMode } from './preflight'

import { SceneTable, unsuitable } from './rehearsal-scenes'
import { accessLost, RehearsalHistory, useHistory, legacyRun, time } from './rehearsal-history'
import { sameCanvas, RehearsalReport } from './rehearsal-report'
import './simulation.css'

const SceneForm = lazy(() =>
  import('./scene-form').then(({ SceneForm }) => ({ default: SceneForm })),
)

type Props = {
  workflowId: string
  document: WorkflowDocument
  title: string
  brief: string
  revision: number
  risks: import('@flowpilot/contracts').FlowFinding[]
  invalid: boolean
  dirty: boolean
  check?: () => void
  focus: (id: string) => void
  highlight: (steps: SimulationStep[]) => void
  close: (denied?: boolean) => void
}
const tabs = ['测试场景', '历史场景', '预演记录'] as const
const ids = (scenes: RehearsalScene[]) => scenes.map((s) => s.id)
const runPath = (r: RehearsalRun) =>
  (r.setVersionId ? '/rehearsals/runs/' : '/simulations/') + r.id

export function SimulationLab({
  workflowId,
  document: doc,
  title,
  brief,
  revision,
  invalid,
  dirty,
  risks,
  check,
  focus,
  highlight,
  close,
}: Props) {
  const [tab, switchTab] = useState<(typeof tabs)[number]>('测试场景')
  const [expanded, expand] = useState(false)
  const [config, configure] = useState<GeneratorMode | undefined>({ mode: 'new' })
  const [rule, setRule] = useState(brief)
  const [set, setGroup] = useState<RehearsalSetSnapshot>()
  const [selected, select] = useState<string[]>([])
  const [copyPending, copyDraft] = useState<() => void>()
  const [form, edit] = useState<{ initial?: RehearsalScene }>()
  const [undo, setUndo] = useState<RehearsalScene[]>()
  const [busy, waiting] = useState(false)
  const [error, warn] = useState('')
  const [note, inform] = useState('')
  const [run, report] = useState<RehearsalRun>()
  const [baseline, compare] = useState<RehearsalRun>()
  const [readonly, replay] = useState(false)
  const [retry, setRetry] = useState<() => void>()
  const entry = useRef<HTMLButtonElement>(null)
  const active = useRef(false)
  const mounted = useRef(true)
  const { definition } = doc
  const first = !!config && config.mode === 'new' && !set
  function denied() {
    if (!mounted.current) return
    mounted.current = false
    queryClient.removeQueries({ queryKey: ['rehearsal', workflowId] })
    queryClient.removeQueries({ queryKey: ['preflight-session', workflowId] })
    close(true)
  }
  const pending = useHistory<RehearsalPage<RehearsalRunSummary>>(
    workflowId,
    'rehearsals/runs?done=false&limit=1',
    denied,
    first,
  )
  const recent = useHistory<RehearsalPage<RehearsalSetSummary>>(
    workflowId,
    'rehearsals/sets?limit=1',
    denied,
    first,
  )
  const unfinished = pending.data?.items[0]
  const latest = recent.data?.items[0]
  useEffect(() => {
    entry.current?.focus({ preventScroll: true })
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    if (risks.length) {
      switchTab('测试场景')
      configure({ mode: 'new' })
      setRule(brief)
    }
  }, [risks, brief])
  const reset = () => {
    copyDraft(undefined)
    warn('')
    setRetry(undefined)
    inform('')
  }
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ['rehearsal', workflowId] })
  async function perform(
    work: () => Promise<void>,
    retryAction?: () => void,
    asCopy?: () => void,
  ) {
    if (active.current) return
    active.current = true
    waiting(true)
    reset()
    try {
      await work()
    } catch (e) {
      if (accessLost(e)) return denied()
      warn(
        e instanceof ApiError
          ? e.detail || e.message
          : '连接中断，已保存的进度可在预演记录中恢复。',
      )
      if (asCopy && e instanceof ApiError && e.status === 409) copyDraft(() => asCopy)
      else if (retryAction) setRetry(() => retryAction)
    } finally {
      active.current = false
      waiting(false)
    }
  }
  function showScenes(group: RehearsalSetSnapshot, chosen = ids(group.scenes)) {
    switchTab('测试场景')
    configure(undefined)
    edit(undefined)
    setRule(group.brief)
    setGroup(group)
    select(chosen)
    report(undefined)
    setUndo(undefined)
    highlight([])
  }
  async function previousFull(r: RehearsalRun): Promise<RehearsalRun | undefined> {
    if (r.priorFullId) return api('/rehearsals/runs/' + r.priorFullId)
  }
  function retainBaseline(r: RehearsalRun) {
    if (r.scope === 'full' || baseline?.scope !== 'full') compare(r)
  }
  function openSet(id: string) {
    return perform(
      async () => {
        const group: RehearsalSet = await api('/rehearsals/sets/' + id)
        if (!mounted.current) return
        showScenes(group)
        compare(undefined)
        if (group.lastRun) {
          const last: RehearsalRun = await api('/rehearsals/runs/' + group.lastRun.id)
          compare(
            last.scope === 'full' && last.done ? last : ((await previousFull(last)) ?? last),
          )
          inform(
            '上次预演 ' +
              time(last.createdAt) +
              ' · ' +
              last.different +
              ' 个偏差' +
              (sameCanvas(last.definitionSnapshot, definition)
                ? ' · 画布一致'
                : ' · 画布已更新'),
          )
        }
      },
      () => void openSet(id),
    )
  }
  function save(
    scenes: RehearsalScene[],
    name = set?.name ?? title,
    copy = false,
    source = set?.brief ?? rule,
    notice = '',
    before?: RehearsalScene[],
    requestId = crypto.randomUUID(),
  ) {
    const newGroup = config?.mode === 'new'
    const previous = newGroup ? undefined : set
    const original = previous?.id || undefined
    const next = previous
      ? scenes.filter(
          (s) => selected.includes(s.id) || !previous.scenes.some((old) => old.id === s.id),
        )
      : scenes
    return perform(
      async () => {
        const group: RehearsalSet = await api('/rehearsals/sets', {
          workflowId,
          brief: source,
          name,
          scenes,
          requestId,
          ...(copy ? { copyOf: original } : { baseId: original }),
        })
        if (!mounted.current) return
        if (!previous || copy) compare(undefined)
        showScenes(group, ids(next))
        inform(notice)
        setUndo(before)
      },
      () => void save(scenes, name, copy, source, notice, before, requestId),
      () => void save(scenes, name, true, source, notice, before),
    )
  }
  const accept = async (candidates: RehearsalScene[], notice: string) => {
    const rows = set?.scenes ?? []
    if (config?.mode === 'new') await save(candidates, title, false, rule, notice)
    else if (config?.target)
      await save(
        rows.map((s) => (s.id === config.target?.id ? { ...candidates[0]!, id: s.id } : s)),
        undefined,
        false,
        rule,
        notice,
      )
    else await save([...rows, ...candidates], undefined, false, rule, notice)
  }
  const manual = (s: RehearsalScene) => {
    if (config?.mode === 'new') return void save([s], title, false, rule)
    if (set)
      void save(
        form?.initial
          ? set.scenes.map((old) => (s.id === old.id ? s : old))
          : [...set.scenes, s],
      )
  }
  function display(r: RehearsalRun) {
    switchTab('测试场景')
    configure(undefined)
    setGroup(r.set)
    report(r)
    select(r.sceneIds)
    setRule(r.set.brief)
    setUndo(undefined)
    highlight(r.results[0]?.state.steps ?? [])
  }
  async function progress(r: RehearsalRun) {
    while (mounted.current) {
      display(r)
      if (r.scope === 'debug' || r.done) break
      r = await api(runPath(r) + '/advance', { version: r.version })
    }
    refresh()
  }
  function openRun(id: string, legacy = false) {
    return perform(
      async () => {
        const r: RehearsalRun = legacy
          ? legacyRun(await api('/simulations/' + id))
          : await api('/rehearsals/runs/' + id)
        if (!mounted.current) return
        compare(await previousFull(r))
        replay(r.done)
        await progress(r)
      },
      () => void openRun(id, legacy),
    )
  }
  function start(sceneIds: string[], debug = false, requestId = crypto.randomUUID()) {
    if (!set || invalid || !sceneIds.length) return
    const bad = set.scenes.find((s) => sceneIds.includes(s.id) && unsuitable(s, definition))
    if (bad) {
      warn(bad.name + ' · ' + unsuitable(bad, definition) + '，请返回场景核对。')
      return
    }
    return perform(
      async () => {
        const r: RehearsalRun = await api('/rehearsals/runs', {
          workflowId,
          definitionSnapshot: definition,
          setVersionId: set.id,
          sceneIds,
          requestId,
          command: debug ? { mode: 'step' } : undefined,
        })
        if (!mounted.current) return
        if (r.priorFullId) {
          const prior = [run, baseline].find((item) => item?.id === r.priorFullId)
          compare(prior ?? (await previousFull(r)))
        } else if (run) retainBaseline(run)
        replay(false)
        await progress(r)
      },
      () => void start(sceneIds, debug, requestId),
    )
  }
  function advance(command: SimulationCommand) {
    if (!run || run.done) return
    return perform(
      async () => {
        const data = await api(runPath(run) + '/advance', { version: run.version, command })
        await progress(run.setVersionId ? data : legacyRun(data))
      },
      () => void openRun(run.id, !run.setVersionId),
    )
  }
  const tabButton = (label: (typeof tabs)[number]) => (
    <button
      key={label}
      ref={label === '测试场景' ? entry : undefined}
      disabled={busy}
      aria-pressed={tab === label}
      onClick={() => {
        switchTab(label)
        reset()
      }}
    >
      {label}
    </button>
  )
  const current = tab === '测试场景'
  const generate = (target?: RehearsalScene, focus?: string) => {
    reset()
    configure({ mode: target ? 'replace' : 'append', target, focus })
  }
  const back = () => {
    reset()
    configure(undefined)
    if (set) setRule(set.brief)
  }

  return (
    <section
      className={'lab' + (expanded ? ' rhExpanded' : '')}
      aria-label="活动预演"
      aria-busy={busy}
    >
      <header className="labTop">
        <b>
          <FlaskConical size={17} />
          活动预演
        </b>
        {tabs.map(tabButton)}
        <span className="rhFill" />
        {busy ? (
          <span role="status">处理中…</span>
        ) : (
          <small>模拟数据 · 不发送真实权益或消息</small>
        )}
        {current && (!config || config.mode !== 'new') && (
          <button
            disabled={busy}
            onClick={() => {
              reset()
              configure({ mode: 'new' })
              setRule(brief)
            }}
          >
            新建场景组
          </button>
        )}
        <button
          aria-label={expanded ? '收起预演' : '展开预演'}
          title={expanded ? '收起预演' : '展开预演'}
          onClick={() => expand(!expanded)}
        >
          {expanded ? <ChevronsDown size={18} /> : <ChevronsUp size={18} />}
        </button>
        <button aria-label="关闭活动预演" onClick={() => close()}>
          <X size={18} />
        </button>
      </header>
      {invalid && current && (
        <div className="rhWarning">
          流程有结构错误，请先核对节点与连线。仍可查看历史。
          {check && (
            <button
              onClick={() => {
                expand(false)
                check()
              }}
            >
              打开流程检查
            </button>
          )}
        </div>
      )}
      {(error || note) && (
        <div className="rhWarning" role="alert">
          {error || note}{' '}
          {copyPending && (
            <button disabled={busy} onClick={copyPending}>
              将修改另存为新组
            </button>
          )}
          {retry && (
            <button disabled={busy} onClick={retry}>
              重试
            </button>
          )}
        </div>
      )}
      {current && first && (
        <>
          {unfinished ? (
            <div className="rhLine">
              未完成 · {unfinished.name} · {unfinished.completed} / {unfinished.total} ·
              沿用原画布
              <button disabled={busy} onClick={() => void openRun(unfinished.id)}>
                继续预演
              </button>
            </div>
          ) : latest ? (
            <div className="rhLine">
              {latest.name} · {time(latest.createdAt)} · {latest.count} 个场景 ·{' '}
              {latest.lastRun ? latest.lastRun.different + ' 个偏差' : '待确认'}
              <button disabled={busy} onClick={() => void openSet(latest.id)}>
                {!latest.brief || !sameRehearsalRules(latest.brief, brief)
                  ? '核对历史规则'
                  : latest.lastRun
                    ? '复用上次场景'
                    : '继续核对'}
              </button>
            </div>
          ) : null}
        </>
      )}
      {!current ? (
        <RehearsalHistory
          key={tab}
          workflowId={workflowId}
          sets={tab === '历史场景'}
          brief={brief}
          busy={busy}
          denied={denied}
          useSet={openSet}
          openRun={openRun}
        />
      ) : config ? (
        <Preflight
          activityBrief={brief}
          locate={(id) => {
            expand(false)
            focus(id)
          }}
          failure={error}
          copyPending={copyPending}
          retry={retry}
          denied={denied}
          key={config.mode}
          {...{ workflowId, revision, risks, invalid, dirty, config, accept }}
          document={doc}
          brief={rule}
          setBrief={setRule}
          existing={config.mode === 'new' ? [] : (set?.scenes ?? [])}
          saving={busy}
          history={() => switchTab('历史场景')}
          manual={() => edit({})}
          back={set ? back : undefined}
        />
      ) : run ? (
        <RehearsalReport
          key={run.id}
          {...{ run, baseline, definition, brief, busy, readonly, invalid, advance }}
          restart={start}
          supplement={(s) => {
            retainBaseline(run)
            generate(undefined, s)
          }}
          back={() => {
            if (run.setVersionId) {
              retainBaseline(run)
              showScenes(run.set, run.sceneIds)
            } else void save(run.set.scenes, run.name, false, '')
          }}
          locate={(id, steps) => {
            expand(false)
            highlight(steps)
            focus(id)
          }}
        />
      ) : (
        set && (
          <SceneTable
            key={set.id}
            {...{ set, brief, definition, busy, selected, select, save, generate }}
            disabled={invalid}
            edit={(initial) => edit({ initial })}
            remove={(id) =>
              void save(
                set.scenes.filter((s) => s.id !== id),
                undefined,
                false,
                rule,
                '',
                set.scenes,
              )
            }
            undo={undo ? () => void save(undo) : undefined}
            start={(debug) => void start(selected, debug)}
          />
        )
      )}
      {form && (
        <Suspense fallback={<span role="status">正在打开场景编辑…</span>}>
          <SceneForm
            onChange={reset}
            saving={busy}
            failure={error}
            copyPending={copyPending}
            initial={form.initial}
            definition={definition}
            onSave={manual}
            onClose={() => {
              if (!busy) {
                edit(undefined)
                reset()
              }
            }}
          />
        </Suspense>
      )}
    </section>
  )
}
