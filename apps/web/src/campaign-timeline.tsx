import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { ChevronDown, History } from 'lucide-react'
import { campaignTimeline } from '@flowpilot/contracts'
import { api, ApiError, queryClient } from './api'
import { approvalTime } from './approval-display'
import './campaign-timeline.css'

type Props = { user: string; workflowId: string }
const labels = {
  'workflow.created': '创建草稿',
  'workflow.updated': '修改草稿',
  'approval.submitted': '提交审批',
  'approval.approved': '审批通过',
  'approval.rejected': '审批驳回',
  'workflow.published': '发布活动',
  'workflow.restored': '恢复为草稿',
}

export function CampaignTimeline(props: Props) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <div className="campaignTimeline">
      <button
        type="button"
        className="timelineToggle"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <History size={17} aria-hidden="true" />
        操作时间线
        <span aria-hidden="true">全部版本</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && <Events id={id} {...props} />}
    </div>
  )
}

function Events({ id, user, workflowId }: Props & { id: string }) {
  const panel = useRef<HTMLElement>(null)
  const queryKey = ['timeline', user, workflowId]
  const history = useInfiniteQuery({
    queryKey,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const url =
        '/workflows/' + workflowId + '/timeline' + (pageParam ? '?before=' + pageParam : '')
      return campaignTimeline.parse(await api(url, undefined, 'GET', signal))
    },
    getNextPageParam: (page) => page.nextCursor,
    gcTime: 0,
  })
  const denied = history.error instanceof ApiError && [403, 404].includes(history.error.status)
  // Only a transient failure loading an older page may retain previous results.
  const visible = !history.isError || (history.isFetchNextPageError && !denied)
  const items = visible ? (history.data?.pages.flatMap((page) => page.items) ?? []) : []
  const loaded = items.length > 0
  useLayoutEffect(() => {
    if (loaded) panel.current?.scrollIntoView({ block: 'nearest' })
  }, [loaded])
  return (
    <section id={id} ref={panel} tabIndex={0} aria-label="活动操作时间线">
      {items.length > 0 ? (
        <ol>
          {items.map((event) => (
            <li key={event.id} data-action={event.action}>
              <div className="timelineEvent">
                <strong>{labels[event.action]}</strong>
                {(event.sourceRevision || event.revision) && (
                  <span>
                    {event.sourceRevision && '从 V' + event.sourceRevision}
                    {event.sourceRevision && event.revision && ' → '}
                    {event.revision && 'V' + event.revision}
                  </span>
                )}
                <span>{event.actor}</span>
                <time dateTime={event.createdAt}>{approvalTime(event.createdAt)}</time>
              </div>
              {event.comment && <div className="timelineNote">{event.comment}</div>}
            </li>
          ))}
        </ol>
      ) : (
        !history.isError && (
          <div role="status">{history.isPending ? '正在读取操作记录…' : '暂无操作记录'}</div>
        )
      )}
      {history.isError ? (
        <div role="alert">
          {denied ? '该活动不可见，请检查权限。' : '暂时无法读取操作记录。'}
          <button
            type="button"
            disabled={history.isFetching}
            onClick={() => {
              if (denied) void queryClient.resetQueries({ queryKey })
              else if (history.isFetchNextPageError) void history.fetchNextPage()
              else void history.refetch()
            }}
          >
            重试
          </button>
        </div>
      ) : (
        history.hasNextPage && (
          <button
            type="button"
            disabled={history.isFetching}
            onClick={() => void history.fetchNextPage()}
          >
            {history.isFetchingNextPage ? '正在加载…' : '加载更早记录'}
          </button>
        )
      )}
    </section>
  )
}
