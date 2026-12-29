import { useEffect, useState } from 'react'
import { useQuery, useMutation } from '@tanstack/react-query'
import { CheckCircle2, Clock3, FileCheck2, RefreshCw, Undo2 } from 'lucide-react'
import {
  releaseSchema,
  approvalDetail,
  approverSchema,
  detailSchema,
  registry,
  upstream,
  type Variables,
  type Condition,
  type Approval,
  type Profile,
} from '@flowpilot/contracts'
import { api, ApiError, queryClient, useApprovals } from './api'
import { approvalLabels as labels, approvalTime as stamp } from './approval-display'
import { Difference } from './editor/comparison'
import { CampaignTimeline } from './campaign-timeline'
import { describe, opLabel, portLabel } from './editor/model'
import './approvals.css'

function conditions(group: Condition, variables: Variables): string {
  return group.rules
    .map((rule) => {
      if ('logic' in rule) return '（' + conditions(rule, variables) + '）'
      const output = variables.get(rule.field)
      const value =
        output?.kind === 'money'
          ? '¥' + Number(rule.value) / 100
          : typeof rule.value === 'boolean'
            ? rule.value
              ? '是'
              : '否'
            : JSON.stringify(rule.value)
      return (
        (output?.label ?? rule.field) +
        '（' +
        rule.field.split('.')[0] +
        '） ' +
        opLabel[rule.operator] +
        ' ' +
        value
      )
    })
    .join(group.logic === 'and' ? ' 且 ' : ' 或 ')
}
function errorText(e: Error) {
  if (e instanceof ApiError) {
    if (e.status === 409) return '状态已变化，请刷新后核对最新修订和审批记录。'
    if (e.status === 400) return '请先在画布检查流程，并核对填写的内容。'
    return e.message
  }
  return '无法读取数据，请刷新重试。'
}
function Roles() {
  const users = useQuery({
    queryKey: ['approvers'],
    queryFn: async () => approverSchema.array().parse(await api('/approvers')),
  })
  const revoke = useMutation({
    mutationFn: (id: string) => api('/approvers/' + id + '/revoke', {}),
    onSuccess: () => users.refetch(),
  })
  return (
    <details className="roleBox">
      <summary>审批角色管理</summary>
      {users.data?.map((u) => (
        <div key={u.id}>
          <span>{u.name}</span>
          <button
            disabled={revoke.isPending}
            onClick={() => {
              if (
                confirm(
                  '撤销 ' + u.name + ' 的审批人员角色？已打开的申请也会立即失去该角色的权限。',
                )
              )
                revoke.mutate(u.id)
            }}
          >
            撤销角色
          </button>
        </div>
      ))}
      {users.data?.length === 0 && <p>没有审批人员角色可撤销。</p>}
      {(users.isError || revoke.isError) && <p role="alert">请检查权限并刷新。</p>}
    </details>
  )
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
  base?: number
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
              {base && (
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
              )}
            </div>
          ))}
        </details>
      )}
      {!base && (
        <button
          className="reviewLink"
          onClick={() => (location.hash = '/approvals/' + a.workflowId)}
        >
          管理草稿与版本
        </button>
      )}
      {change.isSuccess && change.variables && (
        <p role="status">已恢复为草稿修订 {change.data.revision}，请重新提交审批。</p>
      )}
      {change.isError && <p role="alert">{errorText(change.error)}</p>}
    </section>
  )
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
  const graph = a.document.definition
  const mine = who.id === a.submitterId
  const canManage =
    mine && !a.workflowDeleted && who.permissions.includes('workflow:manage-own')
  return (
    <article className="snapshot">
      <div className="reviewHeading">
        <span>送审快照 · 修订 {a.revision}</span>
        <b className={a.status}>{labels[a.status]}</b>
      </div>
      <h2>{a.title}</h2>
      <p>{a.brief || '未填写规则'}</p>
      <div className="reviewLog">
        <div>
          <Clock3 size={15} />
          {a.submitter} 提交 · {stamp(a.submittedAt)}
        </div>
        {a.decidedAt && (
          <div>
            <CheckCircle2 size={15} />
            {a.reviewer} {labels[a.status]} · {stamp(a.decidedAt)}
          </div>
        )}
        {a.comment && <blockquote>{a.comment}</blockquote>}
      </div>
      {a.workflowDeleted && <p>活动已删除，仅保留送审快照和审批记录。</p>}
      {canManage && (
        <Releases a={a} user={who.id} refresh={refresh} base={base} showHistory={showHistory} />
      )}
      {canManage && <CampaignTimeline user={who.id} workflowId={a.workflowId} />}
      <p className="reportLine">
        {!a.report ? (
          '送审时没有匹配当前流程的新版整组预演报告'
        ) : a.report.createdAt ? (
          <>
            <span>{`${a.report.name} · 整组 ${a.report.total} 个场景 · 通过 ${a.report.passed} · 失败 ${a.report.failed} · 潜在风险 ${a.report.risk} · 未验证 ${a.report.unverified} · 待确认问题 ${a.report.questions}`}</span>
            <br />
            <small>
              {stamp(a.report.createdAt)} · 通过中仅执行检查 {a.report.technical} · 核对偏差{' '}
              {a.report.failed - (a.report.errors ?? 0)} · 执行异常 {a.report.errors} ·
              送审时结果，核对依据可能包含 AI 建议预期
            </small>
          </>
        ) : a.report.scope === 'full' ? (
          `${a.report.name} · 整组 ${a.report.total} 个场景，${a.report.failed} 个不符`
        ) : (
          `${a.report.name} · ${a.report.total} 笔断言，${a.report.failed} 笔不符`
        )}
      </p>
      {a.previous && (
        <details open>
          <summary>对比上次送审内容</summary>
          <Difference
            before={a.previous}
            after={a}
            labels={['修订 ' + a.previous.revision, '修订 ' + a.revision]}
          />
        </details>
      )}
      <details open>
        <summary>流程明细 · {graph.nodes.length} 个节点</summary>
        {graph.nodes.map((node) => (
          <div key={node.id} className="reviewNode">
            <b>
              {registry[node.type].label}
              <small>{node.id}</small>
            </b>
            <div>
              <p>
                {node.type === 'condition'
                  ? conditions(node.config.when, upstream(graph, node.id))
                  : describe(node)}
              </p>
              {node.type === 'coupon' && <p>券模板 · {node.config.template}</p>}
              {node.type === 'copy' && <p>最多 {node.config.maxLength} 字</p>}
              {node.type === 'classify' && <p>{node.config.prompt}</p>}
              <small>
                {graph.edges
                  .filter((e) => e.source === node.id)
                  .map((e) => portLabel[e.sourcePort] + ' → ' + e.target)
                  .join('　')}
              </small>
            </div>
          </div>
        ))}
      </details>
      {a.status === 'PENDING' &&
        (mine ? (
          <p>等待其他审批人处理。</p>
        ) : (
          who.permissions.includes('approval:review') && (
            <div className="decision">
              <textarea
                aria-label="审批意见"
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
      {canManage && (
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
  const [filter, setFilter] = useState('all')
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
      setFilter('all')
      select(a.id)
      refresh()
    },
  })
  const history = (list.data ?? []).filter((a) => !workflow || a.workflowId === workflow)
  const rows = history.filter(
    (a) =>
      filter === 'all' ||
      (filter === 'mine'
        ? a.submitterId === who.id
        : a.status === 'PENDING' && a.submitterId !== who.id),
  )
  // A workbench link refers to one submission, even when older pending items sort first.
  const linked = selected === undefined && (review || !!target)
  const chosen = linked
    ? rows.find((a) =>
        review ? a.id === target : a.workflowId === scope && a.revision === Number(target),
      )
    : (rows.find((a) => a.id === selected) ?? rows[0])
  // Keep an opened workbench link on the visible snapshot without resetting the active filter.
  useEffect(() => {
    if (!target || linked || !chosen) return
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
          <h1>{current?.title ?? '审批中心'}</h1>
          <p>
            {current
              ? '当前草稿 · 修订 ' + current.revision + '　送审后将保留此版本。'
              : '核对送审版本、活动预演结果和审批意见。'}
          </p>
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
      {who.permissions.includes('admin:manage') && !workflow && <Roles />}
      {submit.isError && <p role="alert">{errorText(submit.error)}</p>}
      {list.isError || (draft.isError && !historyOnly) ? (
        <p role="alert">无法读取申请或草稿，请检查权限。</p>
      ) : list.isPending ? (
        <p>正在加载申请…</p>
      ) : (
        <div className="reviewGrid">
          <section className="reviewList">
            {who.permissions.includes('approval:review') && !workflow ? (
              <div className="reviewTabs">
                {Object.entries({ all: '全部', pending: '待我审批', mine: '我的申请' }).map(
                  ([key, label]) => (
                    <button
                      key={key}
                      aria-pressed={key === filter}
                      onClick={() => {
                        select(chosen?.id ?? '')
                        setFilter(key)
                      }}
                    >
                      {label}
                    </button>
                  ),
                )}
              </div>
            ) : (
              <h2>我的申请 · {rows.length}</h2>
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
              <b>{filter === 'pending' ? '暂无待我审批的申请' : '还没有送审快照'}</b>
              <p>
                {workflow
                  ? '提交后，由另一位审批人核对当前修订。'
                  : '待处理的申请将在这里显示。'}
              </p>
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
