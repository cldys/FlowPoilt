import { useLayoutEffect, useRef } from 'react'
import { useMutation } from '@tanstack/react-query'
import type { campaignSummary } from '@flowpilot/contracts'
import { api, ApiError, useApprovals } from './api'
import { approvalLabels, approvalTime } from './approval-display'
import { CampaignTimeline } from './campaign-timeline'

export type Campaign = ReturnType<typeof campaignSummary.parse>

export function showSubmission(campaign: Campaign, history = false) {
  location.hash =
    '/approvals/' + campaign.id + '/' + campaign.revision + (history ? '/history' : '')
}

export function CampaignActions({
  campaign,
  edit,
  busy,
  inspect,
}: {
  campaign: Campaign
  edit: () => void
  busy: boolean
  inspect: () => void
}) {
  const { id, revisionStatus } = campaign
  const details = <button onClick={() => showSubmission(campaign)}>查看详情</button>
  const modify = (
    <button disabled={busy} onClick={edit}>
      修改活动
    </button>
  )
  switch (revisionStatus) {
    case 'DRAFT':
      return (
        <>
          <button disabled={busy} onClick={edit}>
            编辑
          </button>
          <button className="editGraph" onClick={() => (location.hash = '/workflows/' + id)}>
            编排流程
          </button>
          <button className="nextAction" onClick={inspect}>
            提交审批
          </button>
        </>
      )
    case 'PENDING':
      return (
        <>
          {details}
          <button onClick={inspect}>查看审批进度</button>
        </>
      )
    case 'REJECTED':
      return (
        <>
          <button onClick={inspect}>查看驳回原因</button>
          {modify}
        </>
      )
    case 'APPROVED':
      return (
        <>
          {details}
          <button className="nextAction" onClick={inspect}>
            发布活动
          </button>
        </>
      )
    case 'PUBLISHED':
      return (
        <>
          {details}
          {modify}
          <button onClick={() => showSubmission(campaign, true)}>版本历史</button>
        </>
      )
  }
}

function actionError(error: Error) {
  if (error instanceof ApiError) {
    if (error.status === 400) return '流程未通过校验，请先进入「编排流程」检查并保存。'
    if (error.status === 409) return '状态已变化，请关闭后核对最新版本和审批记录。'
    if (error.status === 403) return error.message
  }
  return '暂时无法确认操作结果，请关闭后刷新活动，核对状态再重试。'
}

export function CampaignDialog({
  campaign,
  user,
  close,
}: {
  campaign: Campaign
  user: string
  close: (notice?: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { id, title, revision, revisionStatus } = campaign
  const submitting = revisionStatus === 'DRAFT'
  const publishing = revisionStatus === 'APPROVED'
  const list = useApprovals(user, !submitting)
  const application = list.data?.find(
    (a) => a.submitterId === user && a.workflowId === id && a.revision === revision,
  )
  const change = useMutation({
    mutationFn: async () => {
      const path = '/workflows/' + id
      if (submitting) return api(path + '/submissions', { revision })
      if (!publishing || application?.status !== 'APPROVED') throw new ApiError(409)
      return api(path + '/releases', { revision, approvalId: application.id })
    },
    onSuccess: () =>
      close('「' + title + '」V' + revision + (submitting ? ' 已提交审批' : ' 已发布')),
  })
  // Close before React removes the dialog so the browser restores focus to the trigger.
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  const canConfirm =
    submitting ||
    (publishing && application?.status === 'APPROVED' && !list.isError && !list.isFetching)
  const heading = submitting
    ? '提交审批'
    : publishing
      ? '发布活动'
      : revisionStatus === 'REJECTED'
        ? '驳回原因'
        : '审批进度'
  return (
    <dialog
      ref={dialog}
      className="draftDialog campaignDialog"
      aria-labelledby="campaignDialogTitle"
      onCancel={(event) => {
        event.preventDefault()
        if (!change.isPending) close()
      }}
    >
      <h2 id="campaignDialogTitle">{heading}</h2>
      <h3>
        {title} · V{revision}
      </h3>
      {submitting ? (
        <p>
          将保留当前版本快照。审批人可查看送审流程和匹配的整组预演报告，包括场景名称与核对明细。
        </p>
      ) : list.isError ? (
        <button className="clearFilters" onClick={() => void list.refetch()}>
          读取审批记录失败，点击重试
        </button>
      ) : list.isPending ? (
        <p>正在读取审批记录…</p>
      ) : !application || (publishing && application.status !== 'APPROVED') ? (
        <p role="alert">未找到匹配的审批记录，请关闭后刷新活动。</p>
      ) : (
        <>
          <p>
            {application.submitter} 提交 · {approvalTime(application.submittedAt)}
          </p>
          {application.status === 'PENDING' ? (
            <p>等待其他审批人处理。</p>
          ) : (
            <p>
              {application.reviewer} {approvalLabels[application.status]}
              {application.decidedAt && ' · ' + approvalTime(application.decidedAt)}
            </p>
          )}
          {application.comment && <blockquote>{application.comment}</blockquote>}
          {publishing && (
            <p>仅供演示。发布后新事件将使用 V{revision}，已有任务继续使用原版本。</p>
          )}
        </>
      )}
      {!publishing && !submitting && <CampaignTimeline user={user} workflowId={id} />}
      {change.isError && <p role="alert">{actionError(change.error)}</p>}
      <div className="actions">
        <button className="secondary" onClick={() => close()} disabled={change.isPending}>
          {submitting || publishing ? '取消' : '关闭'}
        </button>
        {canConfirm && (
          <button
            className="primary"
            disabled={change.isPending || change.isError}
            onClick={() => change.mutate()}
          >
            {submitting ? '确认提交' : '确认发布'}
          </button>
        )}
      </div>
    </dialog>
  )
}
