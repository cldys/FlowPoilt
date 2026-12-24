import { useState } from 'react'
import { ClipboardCheck, RefreshCw } from 'lucide-react'
import { useApprovals } from './api'
import { approvalLabels, approvalTime } from './approval-display'
import './review-tasks.css'

export function ReviewTasks({ user, standalone }: { user: string; standalone: boolean }) {
  const approvals = useApprovals(user)
  const [pending, setPending] = useState(true)
  const rows = (approvals.data ?? []).filter(
    (a) => a.submitterId !== user && (a.status === 'PENDING') === pending,
  )
  return (
    <>
      {standalone && (
        <div className="pageTitle">
          <div>
            <h1>营销工作台</h1>
            <p>核对活动的送审版本，处理审批申请。</p>
          </div>
        </div>
      )}
      <section className="reviewTasks" aria-label="审批任务">
        <div className="toolbar">
          <h2 className="sectionTitle">
            <ClipboardCheck size={18} />
            审批任务
            {approvals.isSuccess && <span aria-live="polite">{rows.length}</span>}
          </h2>
          <div className="campaignFilters">
            <button
              className="refreshCampaigns"
              aria-label="刷新审批任务"
              title="刷新审批任务"
              disabled={approvals.isFetching}
              onClick={() => void approvals.refetch()}
            >
              <RefreshCw size={16} />
            </button>
            <div className="toggle" role="group" aria-label="筛选审批任务">
              <button aria-pressed={pending} onClick={() => setPending(true)}>
                待我审批
              </button>
              <button aria-pressed={!pending} onClick={() => setPending(false)}>
                已处理
              </button>
            </div>
          </div>
        </div>
        <div className="list campaignList">
          {approvals.isPending ? (
            <div className="empty" role="status">
              正在加载审批任务…
            </div>
          ) : approvals.isError ? (
            <button className="empty" onClick={() => void approvals.refetch()}>
              加载失败，点击重试
            </button>
          ) : !rows.length ? (
            <div className="empty" role="status">
              <ClipboardCheck size={26} />
              <b>{pending ? '暂无待我审批的申请' : '暂无已处理的申请'}</b>
            </div>
          ) : (
            <table aria-label="审批任务">
              <thead>
                <tr>
                  <th scope="col">活动名称</th>
                  <th scope="col">申请人</th>
                  <th scope="col">送审版本</th>
                  <th scope="col">审批状态</th>
                  <th scope="col">送审时间</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => (
                  <tr className="draftRow" key={a.id}>
                    <td>
                      <b title={a.title}>{a.title}</b>
                    </td>
                    <td title={a.submitter}>{a.submitter}</td>
                    <td>V{a.revision}</td>
                    <td>
                      <span className="campaignBadge" data-status={a.status}>
                        {approvalLabels[a.status]}
                      </span>
                    </td>
                    <td>
                      <time dateTime={a.submittedAt}>{approvalTime(a.submittedAt)}</time>
                    </td>
                    <td>
                      <div className="campaignActions">
                        <button onClick={() => (location.hash = '/approvals/review/' + a.id)}>
                          {pending ? '去审批' : '查看详情'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </>
  )
}
