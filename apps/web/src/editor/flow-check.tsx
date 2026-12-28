import { useMemo, useState } from 'react'
import { CircleAlert, CircleCheck, Crosshair, Lightbulb, TriangleAlert } from 'lucide-react'
import {
  registry,
  workflowDocument,
  validateGraph,
  type Problem,
  type WorkflowDocument,
} from '@flowpilot/contracts'
import { api } from '../api'
import { connect, fieldLabel, newNode, portLabel, problems, type EditorStore } from './model'
import type { DraftProposal, PreviewTarget } from './canvas'
import { flowRisks, type FlowRisk } from './flow-risks'
import './flow-check.css'

export type CheckResult = {
  source: WorkflowDocument
  issues: Problem[]
  invalid: boolean
  findings: FlowRisk[]
  status: 'pending' | 'failed' | 'complete'
}

export async function inspectFlow(id: string, source: WorkflowDocument): Promise<CheckResult> {
  const { issues, invalid } = problems(source)
  const local = {
    source,
    issues,
    invalid: !!invalid.length,
    findings: issues.length ? [] : flowRisks(source.definition),
  }
  if (invalid.length) return { ...local, status: 'complete' }
  try {
    const result = (await api('/workflows/' + id + '/validate', source)) as {
      issues: Problem[]
      valid: boolean
    }
    if (!Array.isArray(result.issues) || result.valid !== (result.issues.length === 0))
      throw new Error()
    return {
      ...local,
      status: 'complete',
      issues: result.issues.length ? result.issues : issues,
      findings: result.valid ? local.findings : [],
    }
  } catch {
    return { ...local, status: 'failed' }
  }
}

function errorAdvice(issue: Problem): [string, string] {
  const { field, message } = issue
  if (message.startsWith('请连接'))
    return [
      '走到这个出口的用户没有下一步。',
      '在下游节点中选择对应去向。如果无需继续处理，连接独立的结束节点。',
    ]
  if (message.includes('上游变量'))
    return [
      '这条路径取不到引用的数据，无法可靠判断或生成内容。',
      '从该节点可用的上游变量中重新选择，或在本分支先补充数据来源。',
    ]
  if (message.includes('双花括号'))
    return [
      '消息或提示词中的变量无法解析。',
      '删除不完整的引用，再用「插入上游变量」选择所需字段。',
    ]
  if (message.includes('无法到达'))
    return ['触发活动后不会执行这个节点。', '从上游空闲出口连到这个节点，或移除不需要的节点。']
  if (message.includes('环路'))
    return [
      '路径回到已执行的节点，无法正常结束。',
      '双击移除回连线，将出口指向后续节点或独立的结束节点。',
    ]
  if (message.includes('汇聚'))
    return [
      '不同分支汇入同一个节点，执行路径不明确。',
      '给各个分支分别配置下游节点和独立的结束节点。',
    ]
  if (message.includes('触发节点'))
    return [
      '活动缺少唯一、有效的启动入口。',
      '保留一个触发节点，移除指向触发节点的连线，再连接后续步骤。',
    ]
  const key = field.split('.').at(-1) ?? field
  const advice: Record<string, string> = {
    amountFen: '将券面额填写为大于 0 的金额，保留至多两位小数。',
    points: '将赠送积分改为正整数。',
    duration: '填写正整数，并确认选的是秒、分钟、小时还是天。',
    at: '重新选择有效的等待日期和时间。',
    template: '填写有效的优惠券模板名称，不能只输入空格。',
    message: '输入非空短信内容，长度不超过 500 字。',
    maxLength: '将文案字数设为 1 至 500 之间的整数。',
    categories: '设置 2 至 10 个不同的非空类别。',
    reason: '填写该分支的结束原因。',
    prompt: '填写非空的模型提示词。',
    value: '按变量类型填写判断值，金额和数量不能为负数。',
    operator: '为当前变量选择适用的比较方式。',
  }
  return [
    '该配置无法保存或执行。',
    advice[key] ??
      '在节点属性中核对' + (fieldLabel[key] ?? '此项') + '的必填项、类型与取值范围。',
  ]
}

// Only offer a complete, unambiguous graph repair. Never select an arbitrary orphan or reward.
function endRepair(check: CheckResult, revision: number): DraftProposal | undefined {
  const { source, issues } = check
  if (check.invalid || check.status !== 'complete') return
  const gaps = issues.filter((i) => ['yes', 'no', 'next'].includes(i.field))
  if (gaps.length !== 1) return
  const { nodeId, field } = gaps[0]!
  if (!nodeId || !(field === 'yes' || field === 'no' || field === 'next')) return
  if (!source.layout[nodeId]) return
  const after = structuredClone(source)
  const { nodes, edges } = after.definition
  const detached = nodes.filter(
    (n) => n.type === 'end' && !edges.some((e) => e.target === n.id),
  )
  if (detached.length > 1) return
  let end = detached[0]
  if (!end) {
    const { node, point } = newNode(after, 'end', nodeId, field)
    end = node
    after.layout[end.id] = point
    nodes.push(end)
  }
  if (end.type !== 'end') return
  connect(nodeId, field, end.id)(after)
  if (!workflowDocument.safeParse(after).success || validateGraph(after.definition).length)
    return
  const label = '「' + portLabel[field] + '」出口'
  return {
    revision,
    before: source,
    sourceDoc: source,
    after,
    changes: [
      {
        nodeId,
        label,
        from: '未连接',
        to:
          (detached.length ? '连接已有' : '新建并连接') +
          '结束节点 ' +
          end.id +
          '（' +
          end.config.reason +
          '）',
      },
    ],
  }
}

type Props = {
  check: CheckResult
  store: EditorStore
  busy: boolean
  canReview: boolean
  preview?: DraftProposal
  showPreview: (target?: PreviewTarget) => void
  locate: (id: string) => void
  editNode: (id: string) => void
  retry: () => void
  review: () => void
  simulate: () => void
}

export function FlowReport({
  check,
  store,
  busy,
  canReview,
  preview,
  showPreview,
  locate,
  editNode,
  retry,
  review,
  simulate,
}: Props) {
  const { doc, saved } = store.getState()
  const { source, issues, findings, status, invalid } = check
  const repair = useMemo(() => endRepair(check, saved.revision), [check, saved.revision])
  const stale = source !== doc
  const blocked = busy || !!preview
  const previewing = repair && preview === repair
  const [expanded, setExpanded] = useState<{ check: CheckResult; count: number }>()
  const visible = expanded?.check === check ? expanded.count : 5
  const risks = findings.filter((f) => f.level === 'risk')
  const suggestions = findings.filter((f) => f.level === 'suggestion')
  const rows = [
    ...issues.map((i) => {
      const [impact, advice] = errorAdvice(i)
      return {
        nodeId: i.nodeId,
        level: 'error' as const,
        title: i.message,
        impact,
        advice,
        relatedId: undefined,
      }
    }),
    ...risks,
    ...suggestions,
  ]
  function apply() {
    if (!repair || !previewing || busy) return
    const current = store.getState()
    if (current.doc !== source || current.saved.revision !== repair.revision) return
    current.edit((d) => {
      d.definition = repair.after.definition
      d.layout = repair.after.layout
    })
    showPreview()
  }
  return (
    <section className="flowReport" aria-label="流程检查报告">
      {stale ? (
        <>
          <p role="status">画布已变化，检查结果已失效。</p>
          {!!doc.definition.nodes.length && (
            <button disabled={blocked} onClick={retry}>
              重新检查
            </button>
          )}
        </>
      ) : status === 'pending' ? (
        <p role="status">正在检查当前画布…</p>
      ) : (
        <>
          <header>
            {issues.length > 0 ? (
              <strong className="error">
                <CircleAlert size={16} />
                {issues.length} 个错误
              </strong>
            ) : status === 'complete' ? (
              <strong className="pass">
                <CircleCheck size={16} />
                基础检查通过
              </strong>
            ) : (
              <strong>本地检查结果</strong>
            )}
            {!!risks.length && <span className="risk">{risks.length} 项风险</span>}
            {!!suggestions.length && <span>{suggestions.length} 项建议</span>}
          </header>
          {status === 'failed' && (
            <div className="aiWarning" role="alert">
              服务校验未完成，请重试。
              <button disabled={blocked} onClick={retry}>
                重新检查
              </button>
            </div>
          )}
          <p className="checkScope">
            {invalid
              ? '配置无效，暂时无法保存、导出或仿真。'
              : issues.length
                ? '可保存草稿，修复后才能仿真或送审。'
                : '已检查结构、配置和变量引用。风险提示不影响保存。'}
          </p>
          {rows
            .slice(0, visible)
            .map(({ level, nodeId, title, impact, advice, relatedId }, i) => {
              const node = source.definition.nodes.find((n) => n.id === nodeId)
              const Icon =
                level === 'risk' ? TriangleAlert : level === 'error' ? CircleAlert : Lightbulb
              return (
                <div className="finding" key={i}>
                  <div className="findingTitle">
                    <span className={level}>
                      <Icon size={14} />
                      {{ error: '错误', risk: '风险', suggestion: '建议' }[level]}
                    </span>
                    <strong>{title}</strong>
                  </div>
                  {node && (
                    <div className="checkLocation">
                      <small title={registry[node.type].label + ' · ' + node.id}>
                        {registry[node.type].label} · {node.id}
                      </small>
                      <button disabled={blocked} onClick={() => locate(node.id)}>
                        <Crosshair size={13} />
                        定位节点
                      </button>
                      {relatedId && (
                        <button
                          title={'定位关联节点 · ' + relatedId}
                          disabled={blocked}
                          onClick={() => locate(relatedId)}
                        >
                          关联节点
                        </button>
                      )}
                      <button disabled={blocked} onClick={() => editNode(node.id)}>
                        修改配置
                      </button>
                    </div>
                  )}
                  <p>{impact}</p>
                  <p className="checkAdvice">
                    <b>{level === 'suggestion' ? '复核建议' : '修复建议'}</b> {advice}
                  </p>
                </div>
              )
            })}
          {rows.length > visible && (
            <button onClick={() => setExpanded({ check, count: visible + 10 })}>
              查看更多（剩余 {rows.length - visible} 项）
            </button>
          )}
          {repair && (
            <div className="checkRepair">
              <p>
                若此处应结束流程，可将 {repair.changes[0]!.nodeId} 的{repair.changes[0]!.label}
                {repair.changes[0]!.to}。
              </p>
              {previewing ? (
                <>
                  <button onClick={() => showPreview()}>取消预览</button>
                  <button className="primary" disabled={busy} onClick={apply}>
                    确认应用
                  </button>
                </>
              ) : (
                <button disabled={blocked} onClick={() => showPreview({ patch: repair })}>
                  预览修复
                </button>
              )}
            </div>
          )}
          {!issues.length && (
            <>
              <p className="checkScope">本次未核对活动原文或实际执行结果。</p>
              <footer>
                <button disabled={blocked || !canReview} onClick={review}>
                  对照原文预审
                </button>
                <button disabled={blocked} onClick={simulate}>
                  去仿真预检
                </button>
              </footer>
            </>
          )}
        </>
      )}
    </section>
  )
}
