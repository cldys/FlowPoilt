import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Sparkles, Square, ListChecks } from 'lucide-react'
import {
  generateLocalCases,
  preflightResult,
  type SimulationExample,
  type WorkflowDocument,
} from '@flowpilot/contracts'
import { api, ApiError } from '../api'
import { messages, type Session } from './ai-stream'
import { Dialog } from './transfer'
import { CandidateTable } from './preflight-table'
import './preflight.css'

export type Candidate = {
  sample: SimulationExample
  purposes: Record<string, string>
  origin: string
  brief: string
  adjusted?: boolean
}
type Props = {
  workflowId: string
  revision: number
  document: WorkflowDocument
  brief: string
  initial?: Candidate
  useSample: (plan: Candidate) => void
  close: () => void
}

export function Preflight({
  workflowId,
  revision,
  document,
  brief,
  initial,
  useSample,
  close,
}: Props) {
  const [text, setText] = useState(initial?.brief ?? brief)
  const [plan, setPlan] = useState(initial)
  const [notice, setNotice] = useState('')
  const [stage, setStage] = useState('')
  const active = useRef<AbortController | null>(null)
  const session = useQuery<Session>({
    queryKey: ['preflight-session', workflowId],
    queryFn: () => api('/ai/sessions', { workflowId }),
    staleTime: Infinity,
    gcTime: 0,
  })
  const request = session.data
  const busy = !!stage
  const instruction = text.trim()
  useEffect(() => () => active.current?.abort(), [])
  function stop() {
    active.current?.abort()
    active.current = null
    setStage('')
    setNotice('已停止生成，原用例保留。')
  }
  function local() {
    const result = generateLocalCases(instruction, document.definition)
    if ('question' in result) return setNotice(result.question)
    setNotice('')
    setPlan({ ...result, brief: instruction, origin: '本地规则' })
  }
  async function generate() {
    if (active.current || !request?.available || !instruction) return
    const controller = new AbortController()
    active.current = controller
    setStage('准备生成用例')
    setNotice('')
    let answer = ''
    try {
      await messages(
        request.id,
        { document, revision, instruction, source: 'preflight' },
        controller.signal,
        (event) => {
          if (controller.signal.aborted || active.current !== controller) return
          if (event.type === 'tool') setStage(event.text)
          if (event.type === 'text') answer += event.text
          if (event.type === 'error') setNotice(event.text)
          if (event.type === 'done') {
            if (!event.sample || !event.purposes)
              return setNotice(answer || '未获得完整用例，请补充规则后重试。')
            const result = preflightResult.parse({
              sample: event.sample,
              purposes: event.purposes,
            })
            if ('questions' in result) return setNotice(result.questions.join('\n'))
            setPlan({
              ...result,
              brief: instruction,
              origin: event.call?.model ?? request.modelLabel,
            })
          }
        },
      )
    } catch (e) {
      if (!controller.signal.aborted)
        setNotice(
          e instanceof ApiError && e.status === 409
            ? '活动修订已变化，请重新打开画布。'
            : '请求中断或用例无效，请重试。',
        )
    } finally {
      if (active.current === controller) {
        active.current = null
        setStage('')
      }
    }
  }
  return (
    <Dialog title="生成业务预检用例" close={close}>
      <div className="preflight">
        {plan ? (
          <CandidateTable
            plan={plan}
            apply={useSample}
            back={() => {
              setNotice('')
              setPlan(undefined)
            }}
          />
        ) : (
          <>
            <label htmlFor="preflight-rules">活动规则原文</label>
            <p>
              用原文判断应该发生什么，再根据画布查找容易出错的条件和分支。可在原文后补充想检查的场景。
            </p>
            <textarea
              id="preflight-rules"
              maxLength={2000}
              rows={5}
              disabled={busy}
              placeholder="写明触发条件、参与资格、奖励、时间和限领规则…"
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                setNotice('')
              }}
            />
            <div className="preflightSources">
              <section>
                <ListChecks size={18} /> <strong>本地规则</strong>
                <p>支持会员满额礼和新人转化，覆盖金额、限领、库存或等待边界。数据留在本机。</p>
                <button className="secondary" disabled={!instruction || busy} onClick={local}>
                  本地生成
                </button>
              </section>
              <section>
                <Sparkles size={18} />{' '}
                <strong>{request?.available ? request.modelLabel : 'AI 生成'}</strong>
                <p>
                  {request?.available
                    ? '适用于自定义活动。点击后会将原文和流程结构交给配置的模型，可能产生费用。'
                    : session.isPending
                      ? '正在检查模型连接…'
                      : session.isError
                        ? '暂时无法读取模型状态。'
                        : '当前未启用模型，仍可用本地规则或编辑预置用例。'}
                </p>
                {busy ? (
                  <button className="secondary" onClick={stop}>
                    <Square size={13} />
                    停止生成
                  </button>
                ) : session.isError ? (
                  <button className="secondary" onClick={() => void session.refetch()}>
                    重新连接
                  </button>
                ) : (
                  <button
                    className="primary"
                    disabled={!instruction || !request?.available}
                    onClick={() => void generate()}
                  >
                    AI 生成
                  </button>
                )}
              </section>
            </div>
            {busy && <p role="status">{stage}…</p>}
            {notice && (
              <p role="alert" className="labBad">
                {notice}
              </p>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}
