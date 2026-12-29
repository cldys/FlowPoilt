import { useEffect, useState } from 'react'
import { useQuery, useMutation } from '@tanstack/react-query'
import {
  CheckCircle2,
  ChevronRight,
  FileCheck2,
  FileChartColumn,
  RefreshCw,
  Undo2,
  Workflow,
} from 'lucide-react'
import {
  releaseSchema,
  approvalDetail,
  detailSchema,
  type Approval,
  type Profile,
} from '@flowpilot/contracts'
import { api, ApiError, queryClient, useApprovals } from './api'
import { approvalLabels as labels, approvalTime as stamp } from './approval-display'
import { ApprovalViewer } from './approval-viewer'
import { CampaignTimeline } from './campaign-timeline'
import './approvals.css'

function errorText(e: Error) {
  if (e instanceof ApiError) {
    if (e.status === 409) return '状态已变化，请刷新后核对最新修订和审批记录。'
    if (e.status === 400) return '请先在画布检查流程，并核对填写的内容。'
    return e.message
  }
  return '无法读取数据，请刷新重试。'
}
function Releases({
  a,
  user,
  refresh,
  base,
  showHistory,
}: {
  a: Approval
  user: string
  refresh: () => void
  base: number
  showHistory: boolean
}) {
  const path = '/workflows/' + a.workflowId
  const history = useQuery({
    queryKey: ['releases', user, a.workflowId],
    queryFn: async () => releaseSchema.array().parse(await api(path + '/releases')),
    gcTime: 0,
  })
  const change = useMutation({
    mutationFn: (source?: number) =>
      source
        ? api(path + '/restore', { revision: source, baseRevision: base })
        : api(path + '/releases', { revision: a.revision, approvalId: a.id }),
    onSuccess: () => {
      void history.refetch()
      void queryClient.invalidateQueries({ queryKey: ['drafts', user] })
      refresh()
    },
  })
  const active = history.data?.find((r) => r.current)
  if (history.isError) return <p role="alert">读取发布历史失败</p>
  if (!history.data) return null
  return (
    <section className="releaseBox">
      <div className="reviewHeading">
        <strong>{active ? '当前生效 · 修订 ' + active.revision : '尚未发布'}</strong>
        {a.status === 'APPROVED' && a.revision > (active?.revision ?? 0) && (
          <button
            className="primary"
            disabled={change.isPending}
            onClick={() => change.mutate(undefined)}
          >
            发布修订 {a.revision}
          </button>
        )}
      </div>
      <p>仅供演示。发布只切换新事件入口，已有任务继续使用原版本。</p>
      {active && (
        <button
          className="reviewLink"
          onClick={() => (location.hash = '/executions/published/' + a.workflowId)}
        >
          发送演示事件
        </button>
      )}
      {history.data.length > 0 && (
        <details open={showHistory}>
          <summary>发布历史 · {history.data.length}</summary>
          {history.data.map((r) => (
            <div className="releaseRow" key={r.revision}>
              <div>
                <b>
                  修订 {r.revision} · {r.title}
                </b>
                <p>
                  {r.reviewer} 审批 · {r.publisher} 发布 · {stamp(r.publishedAt)}
                </p>
              </div>
              <button
                className="reviewLink"
                disabled={change.isPending}
                onClick={() => {
                  if (
                    confirm(
                      '将修订 ' +
                        r.revision +
                        ' 复制为新草稿？当前修订 ' +
                        base +
                        ' 将保留在历史中，重新审批发布后才会生效。',
                    )
                  )
                    change.mutate(r.revision)
                }}
              >
                恢复修订 {r.revision}
              </button>
            </div>
          ))}
        </details>
      )}
      {change.isSuccess && change.variables && (
        <p role="status">已恢复为草稿修订 {change.data.revision}，请重新提交审批。</p>
      )}
      {change.isError && <p role="alert">{errorText(change.error)}</p>}
    </section>
  )
}
function reportSummary(report: ReturnType<typeof approvalDetail.parse>['report']) {
  if (!report) return '送审时暂无匹配报告'
  if (!report.createdAt)
    return (
      report.total +
      (report.scope === 'full' ? ' 个场景' : ' 笔断言') +
      ' · ' +
      report.failed +
      ' 项不符'
    )
  const counts = [
    report.failed && report.failed + ' 失败',
    report.risk && report.risk + ' 潜在风险',
    report.unverified && report.unverified + ' 未验证',
  ].filter(Boolean)
  const passed = report.technical
    ? report.passed + ' 通过（' + report.technical + ' 仅执行检查）'
    : '全部通过'
  return report.total + ' 个场景 · ' + (counts.join(' · ') || passed)
}

function Snapshot({
  id,
  who,
  refresh,
  base,
  showHistory,
}: {
  id: string
  who: Profile
  refresh: () => void
  base?: number
  showHistory: boolean
}) {
  const [comment, setComment] = useState('')
  const [view, setView] = useState<'report' | 'flow'>()
  const detail = useQuery({
    queryKey: ['approval', who.id, id],
    queryFn: async () => approvalDetail.parse(await api('/approvals/' + id)),
    gcTime: 0,
  })
  const decide = useMutation({
    mutationFn: (decision: 'APPROVED' | 'REJECTED') =>
      api('/approvals/' + id + '/decision', { decision, comment }),
    onSuccess: refresh,
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) refresh()
    },
  })
  if (detail.isError) return <p role="alert">{errorText(detail.error)}</p>
  const a = detail.data
  if (!a) return <p>正在读取送审快照…</p>
  const mine = who.id === a.submitterId
  const canManage =
    mine && !a.workflowDeleted && who.permissions.includes('workflow:manage-own')
  return (
    <article className="snapshot">
      <div className="reviewHeading">
        <h2>{a.title}</h2>
        <b className={a.status}>{labels[a.status]}</b>
      </div>
      <div className="submissionInfo">
        <span>送审快照 · 修订 {a.revision}</span>
        <span>
          {a.submitter} 提交 · {stamp(a.submittedAt)}
        </span>
      </div>
      {a.workflowDeleted && <p>活动已删除，仅保留送审快照和审批记录。</p>}
      <section className="reviewBrief">
        <h3>活动规则</h3>
        <p>{a.brief || '未填写规则'}</p>
      </section>
      <div className="reviewEvidence">
        <button
          aria-label="查看预演报告"
          disabled={!a.report}
          onClick={() => setView('report')}
        >
          <FileChartColumn size={20} />
          <span>
            <strong>{a.report ? '查看预演报告' : '暂无预演报告'}</strong>
            <small
              data-warning={
                !!(
                  a.report?.failed ||
                  (a.report?.createdAt && (a.report.risk || a.report.unverified))
                )
              }
            >
              {reportSummary(a.report)}
            </small>
          </span>
          {a.report && <ChevronRight size={16} />}
        </button>
        <button aria-label="查看流程" onClick={() => setView('flow')}>
          <Workflow size={20} />
          <span>
            <strong>查看流程</strong>
            <small>{a.document.definition.nodes.length} 个节点 · 只读画布</small>
          </span>
          <ChevronRight size={16} />
        </button>
      </div>
      {view && (
        <ApprovalViewer
          approval={a}
          user={who.id}
          initialView={view}
          onClose={() => setView(undefined)}
        />
      )}
      {a.decidedAt && (
        <div className="reviewLog">
          <div>
            <CheckCircle2 size={15} />
            {a.reviewer} {labels[a.status]} · {stamp(a.decidedAt)}
          </div>
          {a.comment && <blockquote>{a.comment}</blockquote>}
        </div>
      )}
      {a.status === 'PENDING' &&
        (mine ? (
          <p>等待其他审批人处理。</p>
        ) : (
          who.permissions.includes('approval:review') && (
            <div className="decision">
              <label htmlFor="review-comment">审批意见</label>
              <textarea
                id="review-comment"
                maxLength={500}
                placeholder="填写审批意见，驳回时必填"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
              />
              <div>
                <button
                  className="secondary"
                  disabled={!comment.trim() || decide.isPending}
                  onClick={() => decide.mutate('REJECTED')}
                >
                  驳回
                </button>
                <button
                  className="primary"
                  disabled={decide.isPending}
                  onClick={() => decide.mutate('APPROVED')}
                >
                  通过审批
                </button>
              </div>
            </div>
          )
        ))}
      {canManage && base && (
        <>
          <Releases
            a={a}
            user={who.id}
            refresh={refresh}
            base={base}
            showHistory={showHistory}
          />
          <CampaignTimeline user={who.id} workflowId={a.workflowId} />
        </>
      )}
      {canManage && !base && (
        <button
          className="reviewLink"
          onClick={() => (location.hash = '/approvals/' + a.workflowId + '/' + a.revision)}
        >
          查看活动详情 <ChevronRight size={15} />
        </button>
      )}
      {canManage && base && (
        <button
          className="reviewLink"
          onClick={() => (location.hash = '/workflows/' + a.workflowId)}
        >
          <Undo2 size={15} />
          返回画布修改草稿
        </button>
      )}
      {decide.isError && <p role="alert">{errorText(decide.error)}</p>}
    </article>
  )
}
export default function Approvals({ who, route }: { who: Profile; route: string }) {
  const [, , scope, target, view] = route.split('/')
  const review = scope === 'review'
  const workflow =
    !review && who.permissions.includes('workflow:manage-own') ? scope : undefined
  const [selected, select] = useState<string>()
  const canReview = who.permissions.includes('approval:review') && !workflow
  const canManage = who.permissions.includes('workflow:manage-own')
  const [tab, setTab] = useState(canReview ? 'pending' : 'mine')
  const list = useApprovals(who.id)
  const draft = useQuery({
    queryKey: ['reviewDraft', who.id, workflow],
    enabled: !!workflow,
    queryFn: async () => detailSchema.parse(await api('/workflows/' + workflow)),
    gcTime: 0,
  })
  function refresh() {
    void list.refetch()
    if (workflow) void draft.refetch()
    void queryClient.invalidateQueries({ queryKey: ['approval', who.id] })
    void queryClient.invalidateQueries({ queryKey: ['releases', who.id] })
    void queryClient.invalidateQueries({ queryKey: ['activity', who.id] })
    // An in-flight initial read can still contain the history from before a release.
    const timeline = { queryKey: ['timeline', who.id] }
    void queryClient.cancelQueries(timeline).then(() => queryClient.invalidateQueries(timeline))
  }
  const submit = useMutation({
    mutationFn: (revision: number) =>
      api('/workflows/' + workflow + '/submissions', { revision }),
    onSuccess: (a: Approval) => {
      setTab('mine')
      select(a.id)
      refresh()
    },
  })
  // /me can revoke a reviewer's access while the old list is still cached.
  const history = (list.data ?? []).filter(
    (a) => (canReview || a.submitterId === who.id) && (!workflow || a.workflowId === workflow),
  )
  function category(a: Approval) {
    return a.submitterId === who.id ? 'mine' : a.status === 'PENDING' ? 'pending' : 'done'
  }
  // A workbench link refers to one submission, even when older pending items sort first.
  const linked = selected === undefined && (review || !!target)
  const requested = linked
    ? history.find((a) =>
        review ? a.id === target : a.workflowId === scope && a.revision === Number(target),
      )
    : history.find((a) => a.id === selected)
  const filter = !canReview ? 'mine' : requested ? category(requested) : tab
  const rows = history.filter((a) => category(a) === filter)
  const chosen = requested ?? (linked ? undefined : rows[0])
  const pendingCount = history.filter((a) => category(a) === 'pending').length
  // Preserve the selected application across list refreshes and status changes.
  useEffect(() => {
    if (!linked && chosen && !selected) select(chosen.id)
  }, [linked, chosen, selected])
  // Keep an opened workbench link on the visible snapshot without resetting the active filter.
  useEffect(() => {
    if (!target || linked) return
    if (!chosen) {
      window.history.replaceState(null, '', '#/approvals')
      return
    }
    const path = workflow ? workflow + '/' + chosen.revision : 'review/' + chosen.id
    window.history.replaceState(null, '', '#/approvals/' + path)
  }, [target, linked, chosen, workflow])
  // A bookmarked submission can outlive its draft. Only the owner's own snapshot may
  // replace a missing draft on this route. Other access errors must stay visible.
  const historyOnly =
    draft.error instanceof ApiError &&
    draft.error.status === 404 &&
    chosen?.submitterId === who.id
  const current = draft.isError ? undefined : draft.data
  const submitted = current && history.find((a) => a.revision === current.revision)
  return (
    <div className="approvals">
      <div className="pageTitle">
        <div>
          <h1>{workflow ? '活动详情' : '审批中心'}</h1>
          {current && (
            <p>
              {current.title} · 当前草稿修订 {current.revision}
              {!submitted && ' · 送审将共享匹配报告的场景名称与核对明细。'}
            </p>
          )}
        </div>
        <div className="reviewTools">
          <button
            className="reviewLink"
            onClick={() => {
              submit.reset()
              refresh()
            }}
          >
            <RefreshCw size={15} />
            刷新
          </button>
          {current && (
            <button
              className="primary"
              disabled={!list.data || !!submitted || submit.isPending}
              onClick={() => submit.mutate(current.revision)}
            >
              <FileCheck2 size={17} />
              {submitted ? labels[submitted.status] : '提交审批'}
            </button>
          )}
        </div>
      </div>
      {submit.isError && <p role="alert">{errorText(submit.error)}</p>}
      {list.isError || (draft.isError && !historyOnly) ? (
        <p role="alert">无法读取申请或草稿，请检查权限。</p>
      ) : list.isPending ? (
        <p>正在加载申请…</p>
      ) : (
        <div className="reviewGrid">
          <section className="reviewList" aria-label="申请列表">
            {canReview ? (
              <div className="reviewTabs">
                {Object.entries({
                  pending: '待我审批',
                  done: '已处理',
                  ...(canManage ? { mine: '我的申请' } : {}),
                }).map(([key, label]) => (
                  <button
                    key={key}
                    aria-pressed={key === filter}
                    onClick={() => {
                      if (key === filter && chosen) return
                      select('')
                      setTab(key)
                    }}
                  >
                    {label}
                    {key === 'pending' && <span aria-hidden="true">{pendingCount}</span>}
                  </button>
                ))}
              </div>
            ) : (
              <h2>
                {workflow ? '送审记录' : '我的申请'} · {rows.length}
              </h2>
            )}
            {rows.map((a) => (
              <button
                key={a.id}
                className="reviewItem"
                aria-pressed={a.id === chosen?.id}
                onClick={() => select(a.id)}
              >
                <span>
                  <strong>{a.title}</strong>
                  <b className={a.status}>{labels[a.status]}</b>
                </span>
                <small>
                  修订 {a.revision} · {a.submitter} · {stamp(a.submittedAt)}
                </small>
              </button>
            ))}
            {!rows.length && <p className="empty">暂无申请</p>}
          </section>
          {chosen ? (
            <Snapshot
              key={chosen.id}
              id={chosen.id}
              who={who}
              refresh={refresh}
              base={current?.revision}
              showHistory={linked && view === 'history'}
            />
          ) : linked ? (
            <div className="list empty" role="alert">
              未找到指定的审批申请，请刷新或检查权限。
            </div>
          ) : (
            <div className="list empty">
              <FileCheck2 size={26} />
              <b>
                {filter === 'pending'
                  ? '暂无待我审批的申请'
                  : filter === 'done'
                    ? '暂无已处理的申请'
                    : '还没有送审快照'}
              </b>
              {workflow && <p>提交后，由另一位审批人核对当前修订。</p>}
              {current && <CampaignTimeline user={who.id} workflowId={current.id} />}
              {who.permissions.includes('workflow:manage-own') && (
                <button
                  className="reviewLink"
                  onClick={() => (location.hash = workflow ? '/workflows/' + workflow : '')}
                >
                  {workflow ? '打开画布' : '返回工作台'}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
