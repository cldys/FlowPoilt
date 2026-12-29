import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { approvalScenes, type ApprovalScene, type approvalDetail } from '@flowpilot/contracts'
import { api, ApiError } from './api'
import { approvalTime } from './approval-display'
import './approval-report.css'

const labels = { failed: '失败', risk: '潜在风险', unverified: '未验证', passed: '通过' }
const priority = { failed: 0, risk: 1, unverified: 2, passed: 3 }
const summaryOnly = '送审时仅保存了摘要，无法查看场景明细。'

function SceneDetails({ scene }: { scene: ApprovalScene }) {
  return (
    <section className="approvalSceneDetails" aria-label="场景明细" tabIndex={0}>
      <h3>{scene.name}</h3>
      {scene.technical && <p>仅执行检查通过，未核对业务预期。</p>}
      {scene.ai && <p>核对依据包含 AI 建议的预期，确认结果以送审时为准。</p>}
      {scene.error && <p className="approvalSceneError">执行异常 · {scene.error}</p>}
      {scene.events.map((event, index) => (
        <div className="approvalEvent" key={index}>
          <h4>
            事件 {index + 1} · {event.title}
          </h4>
          <dl>
            <div>
              <dt>预期结果</dt>
              <dd>{event.expected.join(' · ') || '未设置预期'}</dd>
            </div>
            <div>
              <dt>实际结果</dt>
              <dd>{event.actual.join(' · ') || '未完成'}</dd>
            </div>
          </dl>
          {event.checks
            .slice()
            .sort((a, b) => priority[a.status] - priority[b.status])
            .map((check, i) => (
              <div className="approvalCheck" key={i}>
                <span className="approvalVerdict" data-result={check.status}>
                  {check.status === 'risk' ? '待确认' : labels[check.status]}
                </span>
                {check.message}
              </div>
            ))}
        </div>
      ))}
    </section>
  )
}

function ReportScenes({ id, user }: { id: string; user: string }) {
  const [selected, select] = useState(0)
  const query = useQuery({
    queryKey: ['approvalScenes', user, id],
    queryFn: async ({ signal }) =>
      approvalScenes.parse(await api('/approvals/' + id + '/scenes', undefined, 'GET', signal)),
    gcTime: 0,
  })
  if (query.isPending)
    return (
      <div className="approvalReportNote" role="status">
        正在读取场景明细…
      </div>
    )
  if (query.isError) {
    const denied = query.error instanceof ApiError && [403, 404].includes(query.error.status)
    return (
      <div className="approvalReportNote" role="alert">
        {denied ? '申请不存在或没有查看权限。' : '读取场景明细失败。'}
        <button disabled={query.isFetching} onClick={() => void query.refetch()}>
          重试
        </button>
      </div>
    )
  }
  const { scenes } = query.data
  if (!scenes?.length) return <div className="approvalReportNote">{summaryOnly}</div>
  const ordered = scenes.slice().sort((a, b) => priority[a.verdict] - priority[b.verdict])
  return (
    <div className="approvalReportBody">
      <div className="approvalSceneList" role="group" aria-label="预演场景">
        {ordered.map((scene, i) => (
          <button key={i} aria-pressed={selected === i} onClick={() => select(i)}>
            <span>{scene.name}</span>
            <span className="approvalVerdict" data-result={scene.verdict}>
              {scene.error ? '执行异常' : labels[scene.verdict]}
            </span>
          </button>
        ))}
      </div>
      <SceneDetails key={selected} scene={ordered[selected]!} />
    </div>
  )
}

export function ApprovalReport({
  approval,
  user,
}: {
  approval: ReturnType<typeof approvalDetail.parse>
  user: string
}) {
  const report = approval.report
  if (!report)
    return <div className="approvalReportNote">送审时没有匹配当前流程的新版整组预演报告</div>
  if (!report.createdAt)
    return (
      <div className="approvalReportNote">
        <strong>
          {report.name} ·{' '}
          {report.scope === 'full'
            ? '整组 ' + report.total + ' 个场景，' + report.failed + ' 个不符'
            : report.total + ' 笔断言，' + report.failed + ' 笔不符'}
        </strong>
        <p>{summaryOnly}</p>
      </div>
    )
  return (
    <div className="approvalReport">
      <div className="approvalReportSummary">
        <div>
          <strong>{report.name}</strong>
          <time dateTime={report.createdAt}>{approvalTime(report.createdAt)}</time>
        </div>
        <div>
          <b>整组 {report.total} 个场景</b>
          <span>通过 {report.passed}</span>
          <span>失败 {report.failed}</span>
          <span>潜在风险 {report.risk}</span>
          <span>未验证 {report.unverified}</span>
          <span>待确认问题 {report.questions}</span>
        </div>
        <small>
          通过中仅执行检查 {report.technical} · 核对偏差 {report.failed - report.errors} ·
          执行异常 {report.errors}
        </small>
      </div>
      <ReportScenes key={approval.id} user={user} id={approval.id} />
    </div>
  )
}
