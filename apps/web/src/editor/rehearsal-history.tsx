import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  sameRehearsalRules,
  type RehearsalPage,
  type RehearsalRunSummary,
  type RehearsalSetSummary,
  type RehearsalRun,
  type SimulationRun,
  type SimulationSummary,
} from '@flowpilot/contracts'
import { api, ApiError } from '../api'

export const time = (value: string | number) =>
  new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
export const scopes = { full: '整组', partial: '局部', debug: '高级调试' }
const verdict = (r: RehearsalRunSummary) =>
  !r.done
    ? '未完成 ' + r.completed + ' / ' + r.total
    : r.failed
      ? r.failed + ' 个执行失败'
      : r.different
        ? r.different + ' 个偏差'
        : r.observed
          ? r.observed + ' 个仅观察'
          : r.total + ' 个符合预期'

export function legacyRun(run: SimulationRun): RehearsalRun {
  const {
    id,
    workflowId,
    name,
    createdAt,
    version,
    done,
    definitionSnapshot,
    state,
    assertions,
    expected,
    events,
    initialState,
  } = run
  const failed = Number(state.jobs.some((j) => j.error))
  const different = Number(!failed && assertions?.some((a) => a.differences.length))
  return {
    id,
    workflowId,
    name,
    createdAt,
    version,
    done,
    definitionSnapshot,
    scope: 'debug',
    total: 1,
    completed: Number(done),
    failed,
    different,
    observed: Number(!expected),
    setVersionId: '',
    priorFullId: null,
    sceneIds: [id],
    set: {
      id: '',
      workflowId,
      name,
      createdAt,
      setId: '',
      brief: '',
      version: 0,
      scenes: [
        {
          id,
          name,
          origin: '旧记录',
          purpose: '原规则未知，整轮保留原始事件及共享状态',
          angles: [],
          sample: { name, events, initialState, expected: expected ?? undefined },
        },
      ],
    },
    results: [
      {
        sceneId: id,
        state,
        assertions,
        status: !done
          ? 'pending'
          : failed
            ? 'failed'
            : different
              ? 'different'
              : !expected
                ? 'observed'
                : 'passed',
      },
    ],
  }
}

export const accessLost = (error: unknown) =>
  error instanceof ApiError && [401, 403, 404].includes(error.status)
export function useHistory<T>(
  workflowId: string,
  path: string,
  denied: () => void,
  enabled = true,
) {
  const request = useQuery({
    queryKey: ['rehearsal', workflowId, path],
    queryFn: ({ signal }) =>
      api('/' + path + '&workflowId=' + workflowId, undefined, 'GET', signal) as Promise<T>,
    gcTime: 0,
    enabled,
  })
  useEffect(() => {
    if (accessLost(request.error)) denied()
  }, [request.error, denied])
  return request
}
export function RehearsalHistory({
  workflowId,
  brief,
  sets,
  useSet,
  openRun,
  denied,
  busy,
}: {
  workflowId: string
  brief: string
  sets: boolean
  useSet: (id: string) => void
  openRun: (id: string, legacy?: boolean) => void
  busy: boolean
  denied: () => void
}) {
  const [page, setPage] = useState(1)
  const [scope, filter] = useState('')
  const [status, change] = useState('')
  const base = (sets ? 'sets' : 'runs') + '?page=' + page + '&limit=10'
  const query = useHistory<RehearsalPage<RehearsalSetSummary | RehearsalRunSummary>>(
    workflowId,
    'rehearsals/' + base + (scope ? '&scope=' + scope : '') + (status ? '&done=' + status : ''),
    denied,
  )
  const old = useHistory<SimulationSummary[]>(workflowId, 'simulations?limit=50', denied, !sets)
  const legacy =
    old.data?.filter(
      (r) => (!scope || scope === 'debug') && (!status || String(r.done) === status),
    ) ?? []
  const { items = [], total = 0 } = query.data ?? {}
  return (
    <>
      {!sets && (
        <div className="rhLine">
          <select
            aria-label="预演范围"
            value={scope}
            onChange={(e) => {
              setPage(1)
              filter(e.target.value)
            }}
          >
            <option value="">全部范围</option>
            {Object.entries(scopes).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <select
            aria-label="预演进度"
            value={status}
            onChange={(e) => {
              setPage(1)
              change(e.target.value)
            }}
          >
            <option value="">所有进度</option>
            <option value="true">已完成</option>
            <option value="false">未完成</option>
          </select>
          <small>按北京时间倒序排列。续跑使用当时的画布。</small>
        </div>
      )}
      <div className="rhScroll">
        {query.isError ? (
          <button onClick={() => void query.refetch()}>加载失败，重试</button>
        ) : query.isPending ? (
          '正在加载…'
        ) : !items.length && !legacy.length ? (
          <p>
            {sets ? '还没有历史场景，生成或手动添加后会自动保留。' : '没有符合条件的预演记录。'}
          </p>
        ) : null}
        {items.map((row) => (
          <div className="rhLine" key={row.id}>
            <div className="rhFill">
              <b>{row.name}</b> <small>{time(row.createdAt)}</small>
              {'count' in row ? (
                <>
                  <div>
                    第 {row.version} 版 · {row.count} 个场景 · {row.origins.join('、')} ·{' '}
                    {row.angles.join('、')}
                  </div>
                  <small>{row.brief || '原规则未知'}</small>
                </>
              ) : (
                <div>
                  {scopes[row.scope]} · {row.total} 个场景
                </div>
              )}
            </div>
            {'count' in row ? (
              <>
                <div>
                  {row.brief && sameRehearsalRules(row.brief, brief)
                    ? '规则一致'
                    : '需核对规则'}
                  <br />
                  <small>
                    {row.lastRun
                      ? scopes[row.lastRun.scope] + ' · ' + verdict(row.lastRun)
                      : '待确认'}
                  </small>
                </div>
                <button disabled={busy} onClick={() => useSet(row.id)}>
                  使用这组场景
                </button>
              </>
            ) : (
              <>
                <span>{verdict(row)}</span>
                <button disabled={busy} onClick={() => openRun(row.id)}>
                  {row.done ? '回放' : '继续预演'}
                </button>
              </>
            )}
          </div>
        ))}
        {page === 1 &&
          legacy.map((r) => (
            <div key={r.id} className="rhLine">
              <div className="rhFill">
                {r.name} · 旧记录 · 原规则未知 <small>{time(r.createdAt)}</small>
              </div>
              <button disabled={busy} onClick={() => openRun(r.id, true)}>
                {r.done ? '回放旧记录' : '继续旧预演'}
              </button>
            </div>
          ))}
        {old.isError && <button onClick={() => void old.refetch()}>重新加载旧记录</button>}
      </div>
      <footer className="rhBar">
        <small>
          共 {total} 条{legacy.length ? '，另有 ' + legacy.length + ' 条旧记录（首页）' : ''}
        </small>
        <span className="rhFill" />
        <button disabled={page === 1} onClick={() => setPage(page - 1)}>
          上一页
        </button>
        第 {page} 页
        <button disabled={page * 10 >= total} onClick={() => setPage(page + 1)}>
          下一页
        </button>
      </footer>
    </>
  )
}
