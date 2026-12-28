import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Sparkles, Plus, FolderClock, Square } from 'lucide-react'
import {
  registry,
  generateScenes,
  mergeScenes,
  previewSceneGaps,
  recommendScenes,
  rehearsalScene,
  sameRehearsalRules,
  type SceneRequest,
  type RehearsalScene,
  type WorkflowDocument,
} from '@flowpilot/contracts'
import { api, ApiError } from '../api'
import { messages, type Session } from './ai-stream'
import { Dialog } from './transfer'
import { SceneDetail } from './rehearsal-scenes'
import { accessLost } from './rehearsal-history'

export type GeneratorMode = {
  mode: 'new' | 'append' | 'replace'
  target?: RehearsalScene
  focus?: string
}
type Props = {
  workflowId: string
  revision: number
  document: WorkflowDocument
  brief: string
  activityBrief?: string
  setBrief: (s: string) => void
  config: GeneratorMode
  risks: import('@flowpilot/contracts').FlowFinding[]
  locate: (id: string) => void
  failure: string
  copyPending?: () => void
  retry?: () => void
  denied: () => void
  existing: RehearsalScene[]
  invalid: boolean
  dirty: boolean
  saving: boolean
  accept: (scenes: RehearsalScene[], note: string) => Promise<void>
  history: () => void
  manual: () => void
  back?: () => void
}
export function Preflight({
  workflowId,
  document,
  revision,
  brief,
  activityBrief,
  setBrief,
  config,
  risks,
  locate,
  failure,
  copyPending,
  retry,
  denied,
  existing,
  invalid,
  dirty,
  saving,
  accept,
  history,
  manual,
  back,
}: Props) {
  const { mode, target } = config
  const initialRule = useRef(brief)
  const savedRule = activityBrief ?? initialRule.current
  const source =
    mode !== 'new'
      ? '当前场景组'
      : sameRehearsalRules(brief, savedRule) && brief.trim()
        ? '已保存的活动规则'
        : '本次填写的规则'
  const [focus, setFocus] = useState(config.focus ?? target?.purpose ?? '')
  const [choice, setChoice] = useState('推荐')
  const [custom, setCustom] = useState('3')
  const [angles, setAngles] = useState<string[] | undefined>(
    target?.angles.length ? target.angles : undefined,
  )
  const [useAi, setUseAi] = useState(false)
  const [stage, setStage] = useState('')
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<ReturnType<typeof mergeScenes>>()
  const active = useRef<AbortController | null>(null)
  const session = useQuery({
    queryKey: ['preflight-session', workflowId],
    queryFn: async () => api('/ai/sessions', { workflowId }) as Promise<Session>,
    gcTime: 0,
    staleTime: Infinity,
  })
  useEffect(() => {
    if (accessLost(session.error)) denied()
  }, [session.error, denied])
  const { definition } = document
  const basis = JSON.stringify([definition, brief, revision, existing])
  useEffect(() => {
    setPreview(undefined)
    if (active.current) {
      active.current.abort()
      active.current = null
      setStage('')
      setError('活动内容已变化，请重新生成。')
    }
    return () => {
      active.current?.abort()
    }
  }, [basis])
  const recommended = useMemo(
    () =>
      recommendScenes(
        brief,
        definition,
        risks.map((f) => f.title),
      ),
    [brief, definition, risks],
  )
  const amount =
    choice === '推荐'
      ? recommended.count
      : choice === '自定义'
        ? Number(custom)
        : Number(choice)
  const request: SceneRequest = {
    mode,
    focus,
    count: target ? 1 : amount,
    angles: angles ?? recommended.angles,
  }
  const badCount = !Number.isInteger(request.count) || request.count < 1 || request.count > 20
  const gaps =
    badCount || recommended.question || !request.angles.length
      ? []
      : previewSceneGaps(brief, definition, request)
  const busy = !!stage || saving
  const limit = mode === 'append' && request.count + existing.length > 50
  const disabled =
    busy ||
    invalid ||
    badCount ||
    limit ||
    !brief.trim() ||
    !request.angles.length ||
    recommended.incompatible ||
    (useAi ? !session.data?.available : !!recommended.question)
  const notice = badCount
    ? '请填写 1 至 20 的整数。'
    : limit
      ? '一组最多 50 个场景，请减少补充数量或另建一组。'
      : !request.angles.length
        ? '至少选择一个检查角度。'
        : !brief.trim()
          ? '请填写活动规则，或手动添加场景。'
          : !useAi || recommended.incompatible
            ? recommended.question
            : ''
  function stop() {
    active.current?.abort()
    active.current = null
    setStage('')
    setError('已停止生成，原场景已保留。')
  }
  async function generate() {
    if (disabled || active.current) return
    setError('')
    const controller = new AbortController()
    active.current = controller
    try {
      let result: ReturnType<typeof mergeScenes>
      if (useAi) {
        setStage('正在准备测试场景')
        let answer = ''
        let output: RehearsalScene[] | undefined
        await messages(
          session.data!.id,
          { source: 'preflight', document, revision, instruction: brief, rehearsal: request },
          controller.signal,
          (event) => {
            if (controller.signal.aborted) return
            if (event.type === 'tool') setStage(event.text)
            if (event.type === 'text') answer += event.text
            if (event.type === 'error') throw Error(event.text)
            if (event.type === 'done' && event.scenes)
              output = rehearsalScene.array().min(1).max(20).parse(event.scenes)
          },
        )
        if (controller.signal.aborted) return
        if (!output) throw Error(answer || '没有收到完整的测试场景，请检查规则后重试。')
        result = mergeScenes(output, request, existing, target?.id)
      } else result = generateScenes(brief, definition, request, existing, target?.id)
      const note = [
        result.notice,
        result.missing.length ? '未覆盖：' + result.missing.join('、') : '',
      ]
        .filter(Boolean)
        .join(' ')
      if (!result.scenes.length) throw Error(note || '没有可新增的场景，请更换检查角度。')
      setStage('')
      if (mode !== 'new' || result.scenes.length !== request.count)
        setPreview({ ...result, notice: note })
      else await accept(result.scenes, note)
    } catch (e) {
      if (!controller.signal.aborted && accessLost(e)) return denied()
      if (!controller.signal.aborted)
        setError(
          e instanceof ApiError && e.status === 409
            ? '活动修订已变化，请重新打开。'
            : e instanceof Error &&
                e.message &&
                !['ZodError', 'SyntaxError', 'TypeError'].includes(e.name)
              ? e.message
              : '请求中断或生成结果不完整，请重试。',
        )
    } finally {
      if (active.current === controller) {
        active.current = null
        setStage('')
      }
    }
  }
  return (
    <>
      <div className="rhSetup rhScroll">
        <div>
          <label htmlFor="rhRule">活动规则原文</label>
          <textarea
            id="rhRule"
            value={brief}
            disabled={busy || mode !== 'new'}
            rows={3}
            maxLength={2000}
            placeholder="写明参与资格、触发方式、奖励和限领规则"
            onChange={(e) => {
              setBrief(e.target.value)
              setAngles(undefined)
              setError('')
            }}
          />
          <small>
            依据 · {source}。仅用于本次预演，使用当前画布{dirty ? '（含未保存修改）' : ''}。
          </small>
          {risks.length > 0 && (
            <p className="rhWarning">
              流程检查提示 · {[...new Set(risks.map((f) => f.title))].join('、')}　
              {[...new Set(risks.flatMap((f) => [f.nodeId, f.relatedId]))].map((id) => {
                const node = definition.nodes.find((n) => n.id === id)
                return (
                  node && (
                    <button
                      key={id}
                      type="button"
                      title={node.id}
                      onClick={() => locate(node.id)}
                    >
                      定位{registry[node.type].label}
                    </button>
                  )
                )
              })}
            </p>
          )}
          <label htmlFor="rhFocus">
            重点检查 <small>选填</small>
          </label>
          <input
            id="rhFocus"
            disabled={busy}
            maxLength={500}
            placeholder="例如，同一会员第二天再次达标能否领券？"
            value={focus}
            onChange={(e) => setFocus(e.target.value)}
          />
        </div>
        <div>
          {!target && (
            <>
              <strong>{mode === 'append' ? '新增数量' : '场景数量'}</strong>
              <div className="rhOptions">
                {['推荐', '5', '10', '20', '自定义'].map((n) => (
                  <button
                    disabled={busy}
                    key={n}
                    aria-pressed={choice === n}
                    onClick={() => setChoice(n)}
                  >
                    {n === '推荐' ? '推荐 ' + recommended.count : n}
                  </button>
                ))}
                {choice === '自定义' && (
                  <input
                    aria-label="自定义数量"
                    type="number"
                    min={1}
                    max={20}
                    value={custom}
                    onChange={(e) => setCustom(e.target.value)}
                    disabled={busy}
                  />
                )}
              </div>
              {recommended.remaining > 0 && mode === 'new' && (
                <small>
                  本次最多生成 20 个，另有 {recommended.remaining} 个推荐场景可稍后补充。
                </small>
              )}
            </>
          )}
          <strong>检查角度</strong>
          <div className="rhOptions">
            {Array.from(new Set([...recommended.angles, ...(target?.angles ?? [])])).map(
              (a) => {
                const on = request.angles.includes(a)
                return (
                  <button
                    key={a}
                    disabled={busy}
                    aria-pressed={on}
                    onClick={() =>
                      setAngles(
                        on ? request.angles.filter((s) => s !== a) : [...request.angles, a],
                      )
                    }
                  >
                    {on && <Check size={13} />}
                    {a}
                  </button>
                )
              },
            )}
          </div>
          {!!gaps.length && <p className="rhWarning">按当前数量可能遗漏 {gaps.join('、')}</p>}
          <strong>生成方式</strong>
          <div className="rhOptions">
            <button disabled={busy} aria-pressed={!useAi} onClick={() => setUseAi(false)}>
              本地生成
            </button>
            <button
              disabled={busy || !session.data?.available}
              aria-pressed={useAi}
              onClick={() => setUseAi(true)}
            >
              <Sparkles size={14} />
              AI 生成
            </button>
            {session.isError ? (
              <button onClick={() => void session.refetch()}>重新连接模型</button>
            ) : (
              !session.data?.available && (
                <small>
                  {session.isPending ? '检查模型状态…' : '模型未启用，可手动添加或使用历史场景'}
                </small>
              )
            )}
          </div>
          {useAi && (
            <small>
              将规则、检查要求及必要的流程结构发送给 {session.data?.modelLabel}，可能产生费用。
            </small>
          )}
          {(notice || error) && (
            <p role="alert" className="rhWarning">
              {error || notice}
            </p>
          )}
        </div>
      </div>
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
              使用历史场景
            </button>
            <button disabled={busy} onClick={manual}>
              <Plus size={15} />
              手动添加
            </button>
          </>
        )}
        <span className="rhFill" />
        {stage ? (
          <>
            <span role="status">{stage}…</span>
            <button onClick={stop}>
              <Square size={14} />
              停止生成
            </button>
          </>
        ) : (
          <button className="primary" disabled={disabled} onClick={() => void generate()}>
            {target ? '重新生成这一条' : mode === 'append' ? '生成补充场景' : '生成测试场景'}
          </button>
        )}
      </footer>
      {preview && (
        <Dialog title="核对生成结果" close={() => setPreview(undefined)}>
          {failure && (
            <p className="rhWarning" role="alert">
              {failure}
              {retry && <button onClick={retry}>重试</button>}
              {copyPending && <button onClick={copyPending}>将修改另存为新组</button>}
            </p>
          )}
          {preview.notice && <p className="rhWarning">{preview.notice}</p>}
          <p className="rhBasis">
            依据 · {source}　{brief}
          </p>
          <div
            className="rhCandidate"
            style={
              target
                ? { display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 16 }
                : undefined
            }
          >
            {target && (
              <div>
                <b>原场景 · {target.name}</b>
                <SceneDetail scene={target} />
              </div>
            )}
            {preview.scenes.map((s) => (
              <div key={s.id}>
                <b>
                  {target ? '替换为 · ' : ''}
                  {s.name}
                </b>
                <SceneDetail scene={s} />
              </div>
            ))}
          </div>
          <footer className="rhBar">
            <button onClick={() => setPreview(undefined)}>取消</button>
            <span className="rhFill" />
            <button
              className="primary"
              disabled={saving}
              onClick={() => void accept(preview.scenes, preview.notice)}
            >
              {mode === 'replace'
                ? '确认替换'
                : mode === 'append'
                  ? '确认补充'
                  : '使用这组场景'}
            </button>
          </footer>
        </Dialog>
      )}
    </>
  )
}
