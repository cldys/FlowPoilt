import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Sparkles, Plus, FolderClock, Square } from 'lucide-react'
import {
  registry,
  rehearsalScene,
  workflowAngles,
  type GenerationStats,
  type WorkflowSceneRequest,
  type RehearsalScene,
  type WorkflowDocument,
  type FlowFinding,
} from '@flowpilot/contracts'
import { api, ApiError } from '../api'
import { messages, type Session } from './ai-stream'
import { SceneDetail } from './rehearsal-scenes'
import { accessLost } from './rehearsal-history'

export type GeneratorMode = {
  mode: 'new' | 'append' | 'replace'
  target?: RehearsalScene
  focus?: string
  remaining?: number
}
export type Generated = {
  scenes: RehearsalScene[]
  requested: number
  notice: string
}
type Props = {
  workflowId: string
  revision: number
  document: WorkflowDocument
  config: GeneratorMode
  risks: FlowFinding[]
  locate: (id: string) => void
  denied: () => void
  setVersionId?: string
  existing: RehearsalScene[]
  invalid: boolean
  saving: boolean
  accept: (result: Generated) => void
  history: () => void
  manual: () => void
  back?: () => void
}

function generationNotice(stats?: GenerationStats) {
  if (!stats) return ''
  return [stats.notice, stats.missing.length ? '未覆盖 · ' + stats.missing.join('、') : '']
    .filter(Boolean)
    .join(' ')
}

export function Preflight({
  workflowId,
  document,
  revision,
  config,
  risks,
  locate,
  denied,
  setVersionId,
  existing,
  invalid,
  saving,
  accept,
  history,
  manual,
  back,
}: Props) {
  const { mode, target, focus } = config
  const capacity = mode === 'append' ? Math.min(20, 50 - existing.length) : 20
  const initial = String(Math.min(config.remaining || 10, capacity))
  const [choice, setChoice] = useState(['5', '10', '20'].includes(initial) ? initial : '自定义')
  const [custom, setCustom] = useState(initial)
  const [stage, setStage] = useState('')
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<Generated>()
  const active = useRef<AbortController | null>(null)
  const session = useQuery({
    queryKey: ['preflight-session', workflowId],
    queryFn: async ({ signal }) =>
      api('/ai/sessions', { workflowId }, 'POST', signal) as Promise<Session>,
    gcTime: 0,
    staleTime: Infinity,
  })
  useEffect(() => {
    if (accessLost(session.error)) denied()
  }, [session.error, denied])
  const { definition } = document
  // Layout-only edits leave the current run basis and pending selection intact.
  const basis = JSON.stringify([definition, revision, setVersionId, target?.id])
  const currentBasis = useRef(basis)
  useEffect(() => {
    if (currentBasis.current !== basis) {
      currentBasis.current = basis
      if (active.current || preview)
        setError('流程或场景版本已变化，原有场景已保留。请重新生成。')
      active.current = null
      setStage('')
      setPreview(undefined)
    }
    return () => active.current?.abort()
  }, [basis])
  const angles = useMemo(
    () => (invalid ? [] : workflowAngles(definition)),
    [definition, invalid],
  )
  const priorityAngles = (focus?.split('、') ?? target?.angles ?? []).filter((a) =>
    angles.includes(a),
  )
  const hintedIds = new Set(
    risks.flatMap((r) => [r.nodeId, r.relatedId]).concat(target?.targetNodeId),
  )
  const priority = definition.nodes.filter((n) => hintedIds.has(n.id))
  const count = target ? 1 : Number(choice === '自定义' ? custom : choice)
  const badCount = !Number.isInteger(count) || count < 1 || count > capacity
  const busy = !!stage || saving
  const disabled = busy || invalid || badCount || !session.data?.online
  const valid = useRef<Generated | undefined>(undefined)

  function stop() {
    active.current?.abort()
    active.current = null
    setStage('')
    if (valid.current) setPreview(valid.current)
    setError(
      valid.current ? '已停止生成，可选择保留下列完整场景。' : '已停止生成，未保存新场景。',
    )
  }
  async function generate() {
    if (disabled || active.current) return
    setError('')
    const controller = new AbortController()
    active.current = controller
    valid.current = undefined
    setStage('正在分析当前流程')
    const rehearsal: WorkflowSceneRequest = {
      version: 3,
      requestId: crypto.randomUUID(),
      mode,
      count,
      setVersionId,
      targetId: target?.id,
      priorityNodeIds: priority.map((n) => n.id),
      priorityAngles,
    }
    let result: Generated | undefined
    let failure = ''
    try {
      await messages(
        session.data!.id,
        { source: 'preflight', instruction: '生成场景', document, revision, rehearsal },
        controller.signal,
        (event) => {
          if (controller.signal.aborted) return
          if (event.type === 'error') {
            if (event.status && [401, 403, 404, 409].includes(event.status))
              throw new ApiError(event.status, event.text)
            failure = event.text
            return
          }
          if (event.type === 'tool') setStage(event.text)
          if (event.type === 'tool' || event.type === 'done') {
            if (event.scenes?.length) {
              const scenes = rehearsalScene.array().min(1).max(count).parse(event.scenes)
              if (scenes.some((s) => !s.sample.expected?.length))
                throw new Error('生成的用例缺少预期结果')
              valid.current = {
                scenes,
                requested: count,
                notice: generationNotice(event.generation),
              }
            }
            if (event.type === 'done') result = valid.current
          }
        },
      )
    } catch (e) {
      if (controller.signal.aborted) return
      if (accessLost(e)) return denied()
      if (e instanceof ApiError && e.status === 409) {
        valid.current = undefined
        failure = e.detail || '活动修订已变化，请重新打开。'
      } else
        failure =
          e instanceof ApiError ? e.detail || e.message : '在线生成中断或返回内容不完整。'
    } finally {
      if (active.current === controller) {
        active.current = null
        setStage('')
      }
    }
    if (controller.signal.aborted) return
    result = result ?? valid.current
    if (!result) {
      setError(failure || '没有收到有效的测试场景，请重试。')
      return
    }
    if (failure)
      result = { ...result, notice: [failure, result.notice].filter(Boolean).join(' ') }
    if (mode === 'new') accept(result)
    else setPreview(result)
  }
  if (preview)
    return (
      <>
        <div className="rhScroll rhCandidate">
          <h3>{target ? '对比替换场景' : '查看新增场景'}</h3>
          {error && <p role="status">{error}</p>}
          {preview.notice && <p>{preview.notice}</p>}
          {target && (
            <div>
              <strong>原场景 · {target.name}</strong>
              <SceneDetail scene={target} definition={definition} />
            </div>
          )}
          {preview.scenes.map((s) => (
            <div key={s.id}>
              <strong>
                {target ? '替换为 · ' : ''}
                {s.name}
              </strong>
              <SceneDetail scene={s} definition={definition} />
            </div>
          ))}
        </div>
        <footer className="rhBar">
          <button disabled={saving} onClick={() => (back ? back() : setPreview(undefined))}>
            取消
          </button>
          <span className="rhFill">
            已生成 {preview.scenes.length} / {preview.requested} 个
          </span>
          <button
            className="primary"
            disabled={saving || invalid}
            onClick={() => accept(preview)}
          >
            {target ? '确认替换' : mode === 'new' ? '保留已生成场景' : '确认补充'}
          </button>
        </footer>
      </>
    )
  return (
    <>
      <div className="rhSetup rhScroll">
        <section>
          <h3>
            {target
              ? '替换「' + target.name + '」'
              : mode === 'append'
                ? '补充本组场景'
                : '根据当前流程生成用例'}
          </h3>
          <p>
            {target
              ? '将保留原场景，查看差异后再确认替换。'
              : mode === 'append'
                ? '优先补充尚未涉及的情况，已生成的场景不计入新增数量。'
                : '每条用例包含输入和预期结果。执行后可对照实际结果。'}
          </p>
          {!target && (
            <div className="rhOptions" role="group" aria-label="用例数量">
              <strong>{mode === 'append' ? '新增数量' : '用例数量'}</strong>
              {['5', '10', '20', '自定义'].map((n) => (
                <button
                  key={n}
                  disabled={busy || Number(n) > capacity}
                  aria-pressed={choice === n}
                  onClick={() => {
                    setChoice(n)
                    setError('')
                  }}
                >
                  {choice === n && <Check size={14} />}
                  {n}
                </button>
              ))}
              {choice === '自定义' && (
                <input
                  type="number"
                  min={1}
                  max={capacity}
                  step={1}
                  value={custom}
                  aria-label="自定义数量"
                  aria-invalid={badCount}
                  disabled={busy}
                  onChange={(e) => setCustom(e.target.value)}
                />
              )}
            </div>
          )}
          {badCount && (
            <span className="rhRed" role="alert">
              请填写 1 至 {capacity} 的整数。每组最多 50 个场景。
            </span>
          )}
          {mode === 'append' && (
            <small>
              本组已有 {existing.length} 个场景，还可补充 {50 - existing.length} 个。
            </small>
          )}
        </section>
        <section className="rhTopics">
          <strong>自动覆盖易错情况</strong>
          {focus && <p>补测方向 · {focus}</p>}
          {risks.length > 0 && (
            <p>来自流程检查 · {[...new Set(risks.map((r) => r.title))].join('、')}</p>
          )}
          {priority.map((n) => (
            <button key={n.id} disabled={busy} onClick={() => locate(n.id)}>
              定位{registry[n.type].label}
            </button>
          ))}
          {angles.length > 0 && (
            <div className="rhChips">
              {angles.slice(0, 3).map((a) => (
                <span key={a}>{a}</span>
              ))}
              {angles.length > 3 && (
                <details>
                  <summary>另有 {angles.length - 3} 个方向</summary>
                  {angles.slice(3).join('、')}
                </details>
              )}
            </div>
          )}
          {session.isPending ? (
            <small>正在检查在线模型…</small>
          ) : session.data?.online ? (
            <details className="rhDisclosure">
              <summary>
                在线 AI · {session.data.modelLabel} · 将发送脱敏配置
                {!badCount && '，最多调用 ' + (Math.ceil(count / 5) + 1) + ' 次'}，可能产生费用
              </summary>
              仅发送脱敏后的触发、分支、条件值、时间、权益配置及检查方向，不发送活动说明、消息正文、真实用户、对话或历史流水。已发出的请求即使停止也可能产生费用。
            </details>
          ) : (
            <p>
              在线生成不可用，{session.isError ? '无法获取模型状态。' : '请配置在线模型。'}
              仍可手动添加或使用历史场景。{' '}
              <button onClick={() => void session.refetch()} disabled={session.isFetching}>
                重新检查
              </button>
            </p>
          )}
        </section>
      </div>
      {error && (
        <div role="alert" className="rhWarning">
          {error}
        </div>
      )}
      <footer className="rhBar">
        {back && (
          <button disabled={busy} onClick={back}>
            返回场景
          </button>
        )}
        {mode === 'new' && (
          <>
            <button disabled={busy} onClick={history}>
              <FolderClock size={15} />
              从历史场景选择
            </button>
            <button disabled={busy} onClick={manual}>
              <Plus size={15} />
              手动添加
            </button>
          </>
        )}
        <span className="rhFill" role="status">
          {stage}
        </span>
        {stage ? (
          <button onClick={stop}>
            <Square size={14} />
            停止生成
          </button>
        ) : (
          <button className="primary" disabled={disabled} onClick={() => void generate()}>
            <Sparkles size={16} />
            {target ? '重新生成这一条' : mode === 'append' ? '生成补充场景' : '生成用例'}
          </button>
        )}
      </footer>
    </>
  )
}
