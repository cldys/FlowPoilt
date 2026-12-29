import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { ChevronsUp, ChevronsDown, FlaskConical, X } from 'lucide-react'
import {
  simulationExample,
  type RehearsalSave,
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
import { Preflight, type Generated, type GeneratorMode } from './preflight'

import { Dialog } from './transfer'
import { SceneDetail, SceneTable, unsuitable } from './rehearsal-scenes'
import {
  accessLost,
  RehearsalHistory,
  useHistory,
  GenerationCalls,
  legacyRun,
  time,
  verdict,
} from './rehearsal-history'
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
type PendingGroup = {
  input: RehearsalSave
  selected: string[]
}
const tabs = ['本次预演', '历史场景', '预演记录'] as const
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
  const [tab, switchTab] = useState<(typeof tabs)[number]>('本次预演')
  const [usage, showUsage] = useState(false)
  const [expanded, expand] = useState(false)
  const [config, configure] = useState<GeneratorMode | undefined>({ mode: 'new' })
  const [legacy, setLegacy] = useState<RehearsalSetSnapshot>()
  const [adopt, confirmExpected] = useState(false)
  const candidateKey = ['rehearsal', workflowId, 'unsaved']
  const [unsaved, setUnsaved] = useState<PendingGroup>()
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
  const first = !!config && config.mode === 'new' && !set && !unsaved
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
  const storageMissing = [recent.error, pending.error].some(
    (e) => e instanceof ApiError && e.status === 503,
  )
  const remembered =
    first && recent.isSuccess && !unsaved
      ? queryClient.getQueryData<PendingGroup>(candidateKey)
      : undefined
  useEffect(() => {
    entry.current?.focus({ preventScroll: true })
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    if (risks.length && !unsaved) {
      switchTab('本次预演')
      configure({ mode: 'new' })
    }
  }, [risks])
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
    fallback = '未能获取预演数据，请重试。',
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
          ? e.detail || (e.status === 429 ? e.message : fallback)
          : fallback,
      )
      if (asCopy && e instanceof ApiError && e.status === 409) copyDraft(() => asCopy)
      else if (retryAction) setRetry(() => retryAction)
    } finally {
      active.current = false
      waiting(false)
    }
  }
  function showScenes(group: RehearsalSetSnapshot, chosen = ids(group.scenes)) {
    switchTab('本次预演')
    configure(undefined)
    edit(undefined)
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
  function importOld(group: RehearsalSetSnapshot) {
    confirmExpected(false)
    setLegacy(group)
  }
  function openSet(id: string, chosen?: string[]) {
    return perform(
      async () => {
        const group: RehearsalSet = await api('/rehearsals/sets/' + id)
        if (!mounted.current) return
        if (!group.sourceDefinition) return importOld(group)
        showScenes(group, chosen)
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
              verdict(last) +
              (sameCanvas(last.definitionSnapshot, definition)
                ? ' · 画布一致'
                : ' · 画布已更新'),
          )
        }
      },
      () => void openSet(id, chosen),
    )
  }
  const forgetCandidate = () => {
    setUnsaved(undefined)
    queryClient.removeQueries({ queryKey: candidateKey })
  }
  function persist(draft: PendingGroup, before?: RehearsalScene[]) {
    const { input } = draft
    return perform(
      async () => {
        const group: RehearsalSet = await api('/rehearsals/sets', input)
        if (
          queryClient.getQueryData<PendingGroup>(candidateKey)?.input.requestId ===
          input.requestId
        )
          queryClient.removeQueries({ queryKey: candidateKey })
        if (!mounted.current) return
        setUnsaved(undefined)
        if (!input.baseId) compare(undefined)
        setLegacy(undefined)
        showScenes(group, draft.selected)
        setUndo(before)
        refresh()
      },
      () => void persist(draft, before),
      input.baseId
        ? () => {
            const copy = {
              ...draft,
              input: {
                ...input,
                baseId: undefined,
                copyOf: input.baseId,
                requestId: crypto.randomUUID(),
              },
            }
            if (unsaved || input.generation) {
              setUnsaved(copy)
              queryClient.setQueryData(candidateKey, copy)
            }
            void persist(copy, before)
          }
        : undefined,
      '未能确认保存结果。',
    )
  }
  function save(
    scenes: RehearsalScene[],
    name = set?.name ?? title,
    copy = false,
    before?: RehearsalScene[],
    generated?: Generated,
  ) {
    const previous = config?.mode === 'new' || legacy ? undefined : set
    const selectedIds = previous
      ? ids(
          scenes.filter(
            (s) => selected.includes(s.id) || !previous.scenes.some((old) => old.id === s.id),
          ),
        )
      : ids(scenes)
    const draft: PendingGroup = {
      input: {
        workflowId,
        name,
        brief: '',
        scenes,
        requestId: crypto.randomUUID(),
        sourceDefinition: generated ? definition : (previous?.sourceDefinition ?? definition),
        generation: generated
          ? {
              requested: generated.requested,
              valid: generated.scenes.length,
              notice: generated.notice.slice(0, 2000),
            }
          : undefined,
        ...(legacy?.id
          ? { copyOf: legacy.id }
          : copy
            ? { copyOf: previous?.id }
            : { baseId: previous?.id }),
      },
      selected: selectedIds,
    }
    if (generated) {
      setUnsaved(draft)
      queryClient.setQueryData(candidateKey, draft)
    }
    return persist(draft, before)
  }
  const accept = (generated: Generated) => {
    const { scenes } = generated
    const rows = set?.scenes ?? []
    const next =
      config?.mode === 'new'
        ? scenes
        : config?.target
          ? rows.map((s) => (s.id === config.target?.id ? { ...scenes[0]!, id: s.id } : s))
          : [...rows, ...scenes]
    void save(next, config?.mode === 'new' ? title : set?.name, false, undefined, generated)
  }
  const manual = (s: RehearsalScene) => {
    if (config?.mode === 'new') return void save([s], title)
    if (!set) return
    const initial = form?.initial
    if (!initial) return void save([...set.scenes, s])
    // The form shows effective values, including answers from earlier runs.
    // Metadata-only edits must keep the original sample and its review identity.
    const before = simulationExample.parse({ ...initial.sample, name: s.name })
    const metadataOnly = JSON.stringify(before) === JSON.stringify(s.sample)
    void save(
      set.scenes.map((old) => {
        if (s.id !== old.id) return old
        if (!metadataOnly) return s
        return {
          ...old,
          name: s.name,
          purpose: s.purpose,
          angles: s.angles,
          sample: { ...old.sample, name: s.name },
        }
      }),
    )
  }
  function display(r: RehearsalRun) {
    switchTab('本次预演')
    configure(undefined)
    setGroup(r.set)
    report(r)
    select(r.sceneIds)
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
    if (!set || invalid || !sceneIds.length || unsaved) return
    if (!set.sourceDefinition) return importOld(set)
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
      undefined,
      '连接中断，已保存的进度可在预演记录中恢复。',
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
      ref={label === '本次预演' ? entry : undefined}
      disabled={busy || !!unsaved}
      aria-pressed={tab === label}
      onClick={() => {
        switchTab(label)
        reset()
      }}
    >
      {label}
    </button>
  )
  const current = tab === '本次预演'
  const generate = (target?: RehearsalScene, focus?: string) => {
    reset()
    const stats = set?.generation
    configure({
      mode: target ? 'replace' : 'append',
      target,
      focus,
      remaining:
        !focus && !target && stats && stats.requested > stats.valid
          ? stats.requested - stats.valid
          : undefined,
    })
  }
  const back = () => {
    reset()
    configure(undefined)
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
        <small className="rhFill rhTitle" title={title}>
          {title} · 当前画布{dirty ? '（含未保存修改）' : ''}
        </small>
        {busy ? (
          <span role="status">处理中…</span>
        ) : (
          <small>模拟数据 · 不发送真实权益或消息</small>
        )}
        <button onClick={() => showUsage(true)}>生成记录</button>
        {current && !unsaved && (!config || config.mode !== 'new') && (
          <button
            disabled={busy}
            onClick={() => {
              reset()
              configure({ mode: 'new' })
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
      {usage && (
        <GenerationCalls
          workflowId={workflowId}
          close={() => showUsage(false)}
          denied={denied}
        />
      )}
      {storageMissing && current && (
        <div role="alert" className="rhWarning">
          服务尚未完成预演升级，请联系管理员。{' '}
          <button
            onClick={() => {
              void recent.refetch()
              void pending.refetch()
            }}
          >
            重新检查存储
          </button>
        </div>
      )}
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
      {!legacy && !form && (error || note) && (
        <div className={error ? 'rhWarning' : 'rhBasis'} role={error ? 'alert' : 'status'}>
          {unsaved ? '场景已保留。' : ''}
          {error || note}{' '}
          {copyPending && (
            <button disabled={busy} onClick={copyPending}>
              将修改另存为新组
            </button>
          )}
          {retry && (
            <button disabled={busy} onClick={retry}>
              {unsaved ? '重试保存' : '重试'}
            </button>
          )}
        </div>
      )}
      {current && first && (
        <>
          {remembered ? (
            <div className="rhLine">
              有 {remembered.input.scenes.length} 个场景尚未确认保存。
              <button
                disabled={busy}
                onClick={() => {
                  setUnsaved(remembered)
                  warn('请重试保存，不会再次调用模型。')
                  setRetry(() => () => void persist(remembered))
                }}
              >
                查看未保存场景
              </button>
            </div>
          ) : unfinished ? (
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
              {latest.lastRun ? verdict(latest.lastRun) : '待运行'}
              <button disabled={busy} onClick={() => void openSet(latest.id)}>
                {latest.lastRun ? '复用上次场景' : '继续查看场景'}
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
          busy={busy}
          denied={denied}
          useSet={openSet}
          openRun={openRun}
        />
      ) : unsaved ? (
        <>
          {!busy && (
            <div className="rhUnsaved">
              <button
                onClick={() => {
                  forgetCandidate()
                  reset()
                  if (set) configure(undefined)
                }}
              >
                放弃未保存的修改
              </button>
            </div>
          )}
          <SceneTable
            set={{
              ...unsaved.input,
              id: '',
              version: 0,
              setId: '',
              createdAt: new Date().toISOString(),
            }}
            unsaved
            selected={unsaved.selected}
            {...{ definition, busy, select, save, generate }}
            disabled
            edit={() => {}}
            remove={() => {}}
            start={() => {}}
          />
        </>
      ) : config ? (
        <Preflight
          locate={(id) => {
            expand(false)
            focus(id)
          }}
          denied={denied}
          key={config.mode}
          {...{ workflowId, revision, risks, config, accept }}
          invalid={invalid || storageMissing || !!remembered || (first && recent.isPending)}
          document={doc}
          setVersionId={config.mode === 'new' ? undefined : set?.id}
          existing={config.mode === 'new' ? [] : (set?.scenes ?? [])}
          saving={busy}
          history={() => switchTab('历史场景')}
          manual={() => {
            reset()
            edit({})
          }}
          back={set ? back : undefined}
        />
      ) : run ? (
        <RehearsalReport
          key={run.id}
          {...{ run, baseline, definition, brief, busy, readonly, invalid, advance, denied }}
          onReview={(r) => {
            report(r)
            refresh()
          }}
          restart={start}
          supplement={(s) => {
            if (!run.set.sourceDefinition) return importOld(run.set)
            retainBaseline(run)
            generate(undefined, s)
          }}
          back={() => {
            if (run.setVersionId) {
              void openSet(run.setVersionId, run.sceneIds)
            } else importOld(run.set)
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
            {...{ set, definition, busy, selected, select, save, generate }}
            disabled={invalid}
            edit={(initial) => edit({ initial })}
            remove={(id) =>
              void save(
                set.scenes.filter((s) => s.id !== id),
                undefined,
                false,
                set.scenes,
              )
            }
            undo={undo ? () => void save(undo) : undefined}
            start={(debug) => void start(selected, debug)}
          />
        )
      )}
      {legacy && (
        <Dialog
          title="复用旧版场景"
          close={() => {
            if (!busy) {
              setLegacy(undefined)
              reset()
            }
          }}
        >
          <p>将保留原有用户、事件时间线和共享状态，另存为一组新场景。旧版预期仅供参考。</p>
          <div className="rhCandidate">
            {legacy.scenes.map((s) => (
              <div key={s.id}>
                <strong>{s.name}</strong>
                <SceneDetail scene={s} definition={definition} />
              </div>
            ))}
          </div>
          {legacy.scenes.some((s) => s.sample.expected) && (
            <label>
              <input
                type="checkbox"
                checked={adopt}
                disabled={busy}
                onChange={(e) => {
                  reset()
                  confirmExpected(e.target.checked)
                }}
              />
              我已核对并确认沿用旧预期
            </label>
          )}
          {error && <p role="alert">{error}</p>}
          <footer className="rhBar">
            <button
              disabled={busy}
              onClick={() => {
                setLegacy(undefined)
                reset()
              }}
            >
              取消
            </button>
            <span className="rhFill" />
            <button
              className="primary"
              disabled={busy || invalid}
              onClick={() =>
                retry
                  ? retry()
                  : void save(
                      legacy.scenes.map((s) =>
                        adopt ? s : { ...s, sample: { ...s.sample, expected: undefined } },
                      ),
                      legacy.name,
                    )
              }
            >
              {retry ? '重试保存' : '另存为新版场景'}
            </button>
          </footer>
        </Dialog>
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
            onSave={(s) => (retry ? retry() : manual(s))}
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
