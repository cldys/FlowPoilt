import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import { useQuery, useMutation } from '@tanstack/react-query'
import {
  detailSchema,
  template,
  templateNames,
  type WorkflowDocument,
  activitySchema,
  type Draft,
  type DraftInput,
  type Profile,
} from '@flowpilot/contracts'
import {
  ArrowUpRight,
  Plus,
  Search,
  X,
  BookOpen,
  Workflow,
  Clock3,
  Ticket,
  UserRoundPlus,
  Layers3,
  BellRing,
  Gift,
  LogOut,
  FileText,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ListFilter,
  RefreshCw,
} from 'lucide-react'
import { api, ApiError, queryClient, useCampaigns } from './api'
import { AvatarMenu } from './avatar-menu'
import { Brand } from './brand'
import {
  CampaignActions,
  CampaignDialog,
  showSubmission,
  type Campaign,
} from './campaign-actions'
import { ReviewTasks } from './review-tasks'
import { CampaignTimeline } from './campaign-timeline'
import { DeleteDialog } from './knowledge-delete'
import { useSessionActivity } from './session-activity'
import { RemoteComparison } from './editor/comparison'
import { ServiceStatus } from './health'
import './workspace.css'
const Editor = lazy(() => import('./editor'))
const Settings = lazy(() => import('./settings'))
const Approvals = lazy(() => import('./approvals'))
const Runs = lazy(() => import('./runs'))
const Knowledge = lazy(() => import('./knowledge'))

const starters = [
  {
    title: templateNames.welcome,
    key: 'welcome',
    label: '新客运营',
    tone: 'violet',
    icon: UserRoundPlus,
    summary: '注册即发券，72 小时后按支付情况赠分或提醒。',
    brief:
      '注册即发一张 20 元优惠券。72 小时后查询新订单，已支付则赠送 100 积分，否则发送一条优惠券提醒。',
  },
  {
    title: templateNames.reward,
    key: 'reward',
    label: '消费激励',
    tone: 'orange',
    icon: Ticket,
    summary: '会员单笔满 100 元领 20 元券，每人限领一次。',
    brief:
      '订单支付成功后，会员单笔实付满 100 元可获一张 20 元优惠券。每人整个活动期间限领一次。',
  },
  {
    title: templateNames.levels,
    key: 'levels',
    label: '分层运营',
    tone: 'green',
    icon: Layers3,
    summary: '仅向会员发券，按等级发放 10、50 或 100 元券。',
    brief:
      '非会员不发券。LV5 及以上会员发 100 元券，LV3 至 LV4 发 50 元券，其他会员发 10 元券。每人只发一张。',
  },
  {
    title: templateNames.recall,
    key: 'recall',
    label: '用户召回',
    tone: 'blue',
    icon: BellRing,
    summary: '超过 30 天未登录时提醒，7 天后检查召回结果。',
    brief: '超过 30 天未登录才发送模拟提醒。7 天后重查登录状态，判断是否召回成功。',
  },
  {
    title: templateNames.bundle,
    key: 'bundle',
    label: '组合激励',
    tone: 'rose',
    icon: Gift,
    summary: '20 元券发放成功后，赠送 100 积分并发短信。',
    brief:
      '手动发放一张 20 元优惠券，每人活动期间限领一次。仅在发券成功后，给同一用户赠送 100 积分，再发送一条模拟短信。',
  },
] as const
const eventTitles: Record<string, string> = {
  'auth.login': '登录工作台',
  'auth.logout': '退出登录',
  'execution.started': '启动测试执行',
  'execution.cancelled': '取消测试执行',
  'execution.resumed': '恢复测试执行',
  'workflow.published': '发布演示版本',
  'workflow.restored': '从发布历史恢复草稿',
  'execution.published': '触发已发布版本',
  'approval.submitted': '提交审批',
  'approval.approved': '通过申请',
  'approval.rejected': '驳回申请',
  'approval.revoked': '撤销审批角色',
  'workflow.created': '创建草稿',
  'workflow.updated': '修改草稿',
  'workflow.deleted': '删除营销活动',
  'knowledge.created': '上传知识文档',
  'knowledge.deleted': '删除知识文档',
  'knowledge.retried': '重试知识文档索引',
  'ai.apply': '确认编排建议',
  'ai.reject': '拒绝编排建议',
}
const timestamp = (v: string, includeYear = false) =>
  new Date(v).toLocaleString('zh-CN', {
    year: includeYear ? 'numeric' : undefined,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
type DraftEdit = DraftInput &
  Partial<Pick<Draft, 'id' | 'revision'>> & { document?: WorkflowDocument }

function DraftDialog({
  user,
  original,
  close,
  onSave,
}: {
  user: string
  original: DraftEdit
  close: () => void
  onSave: (result: Draft, enter: boolean) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const enter = useRef(false)
  const [title, setTitle] = useState(original.title)
  const [brief, setBrief] = useState(original.brief)
  const save = useMutation({
    mutationFn: async (copy: boolean) => {
      const body = { title: title.trim(), brief: brief.trim() }
      const response =
        original.id && !copy
          ? await api(
              '/workflows/' + original.id + '/draft',
              { ...body, baseRevision: original.revision },
              'PUT',
            )
          : await api('/workflows', { ...body, document: original.document })
      return detailSchema.parse(response)
    },
    onSuccess: (result) => onSave(result, enter.current),
  })
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  function submit(e: FormEvent) {
    e.preventDefault()
    enter.current = false
    if (title.trim() && !save.isPending) save.mutate(false)
  }
  const conflict = save.error instanceof ApiError && save.error.status === 409
  return (
    <dialog
      className="draftDialog"
      ref={dialog}
      aria-labelledby="panelTitle"
      onCancel={(event) => {
        event.preventDefault()
        if (!save.isPending) close()
      }}
    >
      <form onSubmit={submit}>
        <header>
          <h2 id="panelTitle">{original.id ? '编辑草稿' : '新建草稿'}</h2>
          <button type="button" aria-label="关闭" disabled={save.isPending} onClick={close}>
            <X size={20} />
          </button>
        </header>
        <label htmlFor="title">活动名称</label>
        <div className="field">
          <input
            id="title"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            maxLength={80}
            placeholder="例如，会员满额礼"
          />
        </div>
        <label htmlFor="brief">活动规则</label>
        <textarea
          id="brief"
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          rows={6}
          maxLength={2000}
          placeholder="描述触发条件、参与人群、奖励和领取限制"
        />
        <div className="meta">
          <span>仅自己可见</span>
          <span>{brief.length} / 2000</span>
        </div>
        {original.id && <CampaignTimeline user={user} workflowId={original.id} />}
        {save.isError && (
          <div role="alert">
            {conflict
              ? '原草稿已被修改。请保留为副本，或关闭后打开最新版本。'
              : save.error instanceof ApiError
                ? save.error.message
                : '保存失败，请重试'}
          </div>
        )}
        {conflict && original.id && original.document && (
          <RemoteComparison
            id={original.id}
            local={{ title, brief, document: original.document }}
          />
        )}
        <div className="actions">
          <button type="button" className="secondary" disabled={save.isPending} onClick={close}>
            取消
          </button>
          {!conflict && (
            <button
              type="button"
              className="secondary"
              disabled={!title.trim() || save.isPending}
              onClick={() => {
                enter.current = true
                save.mutate(false)
              }}
            >
              保存并编排
            </button>
          )}
          {conflict ? (
            <button
              className="primary"
              type="button"
              onClick={() => save.mutate(true)}
              disabled={!title.trim()}
            >
              另存为副本
            </button>
          ) : (
            <button
              type="submit"
              className="primary"
              disabled={!title.trim() || save.isPending}
            >
              {save.isPending ? '正在保存…' : '保存草稿'}
            </button>
          )}
        </div>
      </form>
    </dialog>
  )
}

function Activity({ id }: { id: string }) {
  const history = useQuery({
    queryKey: ['activity', id],
    queryFn: async () => activitySchema.array().parse(await api('/me/activity')),
  })
  return (
    <>
      <div className="pageTitle">
        <div>
          <h1>操作记录</h1>
          <p>当前账号最近的 50 次操作</p>
        </div>
      </div>
      <section className="list">
        {history.isPending ? (
          <div className="empty">正在加载…</div>
        ) : history.isError ? (
          <button className="empty" onClick={() => void history.refetch()}>
            加载失败，点击重试
          </button>
        ) : (
          history.data.map((event, index) => (
            <div className="row" key={index}>
              <span className="itemIcon">
                <Clock3 size={18} />
              </span>
              <div className="info">
                <b>{eventTitles[event.action] ?? event.action}</b>
                {event.title && <p>{event.title}</p>}
              </div>
              <time>{timestamp(event.createdAt)}</time>
            </div>
          ))
        )}
      </section>
    </>
  )
}

const statusLabels = {
  DRAFT: '草稿',
  PENDING: '待审批',
  APPROVED: '待发布',
  REJECTED: '已驳回',
  PUBLISHED: '已发布',
}

function Campaigns({ id }: { id: string }) {
  const [edit, setEdit] = useState<DraftEdit | null>(null)
  const [action, setAction] = useState<Campaign | null>(null)
  const [deleting, setDeleting] = useState<Campaign | null>(null)
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [ascending, setAscending] = useState(false)
  const [notice, setNotice] = useState('')
  const campaigns = useCampaigns(id)
  const open = useMutation({
    mutationFn: async (key: string) => detailSchema.parse(await api('/workflows/' + key)),
    onSuccess: setEdit,
  })
  const remove = useMutation({
    mutationFn: ({ id, revision }: Campaign) => api('/workflows/' + id, { revision }, 'DELETE'),
    onSuccess: (_, campaign) => {
      setDeleting(null)
      setNotice('已删除「' + campaign.title + '」')
      queryClient.setQueryData<Campaign[]>(['drafts', id], (rows) =>
        rows?.filter((row) => row.id !== campaign.id),
      )
      void queryClient.invalidateQueries({ queryKey: ['activity', id] })
      void campaigns.refetch()
    },
    onError: (error) => {
      if (!(error instanceof ApiError) || ![403, 404, 409].includes(error.status)) return
      setDeleting(null)
      setNotice(
        error.status === 409
          ? '活动状态已变化，请核对最新版本和审批记录。'
          : '活动已删除或无法访问，请核对活动列表。',
      )
      void campaigns.refetch()
    },
  })
  const keyword = search.trim().toLocaleLowerCase()
  const activities = campaigns.data ?? []
  const matches = activities
    .filter(
      (d) =>
        (!status || d.revisionStatus === status) &&
        (d.title + ' ' + d.brief).toLocaleLowerCase().includes(keyword),
    )
    .sort((a, b) => (ascending ? 1 : -1) * (Date.parse(a.updatedAt) - Date.parse(b.updatedAt)))
  const SortArrow = ascending ? ArrowUp : ArrowDown
  const clearFilters = () => {
    setSearch('')
    setStatus('')
  }
  const close = () => {
    setEdit(null)
    void campaigns.refetch()
  }
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 3500)
    return () => clearTimeout(timer)
  }, [notice])
  return (
    <>
      <div className="pageTitle">
        <div>
          <h1>营销工作台</h1>
          <p>从一条活动规则开始，整理你的营销流程。</p>
        </div>
        <button className="primary" onClick={() => setEdit({ title: '', brief: '' })}>
          <Plus size={17} />
          新建草稿
        </button>
      </div>
      <h2 className="sectionTitle">
        <BookOpen size={17} />
        从模板开始
      </h2>
      <div className="examples">
        {starters.map(({ icon: Icon, title, brief, summary, label, tone, key }) => (
          <button
            key={title}
            className={'example ' + tone}
            onClick={() => setEdit({ title, brief, document: template(key) })}
          >
            <span className="sampleTop">
              <i>
                <Icon size={21} />
              </i>
              <span>{label}</span>
              <ArrowUpRight size={17} />
            </span>
            <strong>{title}</strong>
            <span className="excerpt">{summary}</span>
          </button>
        ))}
      </div>
      <div className="toolbar">
        <h2 className="sectionTitle">
          <Workflow size={18} />
          我的营销活动
          <span aria-live="polite">
            {status || keyword ? matches.length + ' / ' : ''}
            {activities.length}
          </span>
        </h2>
        <div className="campaignFilters">
          <button
            className="refreshCampaigns"
            aria-label="刷新活动"
            title="刷新活动"
            disabled={campaigns.isFetching}
            onClick={() => void campaigns.refetch()}
          >
            <RefreshCw size={16} />
          </button>
          <div className="field statusFilter">
            <ListFilter size={16} aria-hidden="true" />
            <select
              aria-label="筛选活动状态"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="">全部状态</option>
              {Object.entries(statusLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <ChevronDown size={15} aria-hidden="true" />
          </div>
          <div className="field">
            <Search size={16} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索名称或规则"
              aria-label="搜索营销活动"
            />
          </div>
        </div>
      </div>
      <section className="list campaignList" aria-label="营销活动列表">
        {campaigns.isPending ? (
          <div className="empty">正在加载…</div>
        ) : campaigns.isError ? (
          <button className="empty" onClick={() => void campaigns.refetch()}>
            加载失败，点击重试
          </button>
        ) : !activities.length ? (
          <div className="empty">
            <FileText size={26} />
            <b>还没有营销活动</b>
            <p>选择上方模板，或点击「新建草稿」创建活动。</p>
          </div>
        ) : (
          <table aria-label="我的营销活动">
            <thead>
              <tr>
                <th scope="col">活动名称</th>
                <th scope="col">当前状态</th>
                <th scope="col">最新版本</th>
                <th scope="col">生效版本</th>
                <th scope="col" aria-sort={ascending ? 'ascending' : 'descending'}>
                  <button
                    className="timeSort"
                    onClick={() => setAscending(!ascending)}
                    title={ascending ? '切换为从新到旧' : '切换为从旧到新'}
                  >
                    更新时间
                    <SortArrow size={15} aria-hidden="true" />
                  </button>
                </th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {matches.map((d) => (
                <tr key={d.id} className="draftRow">
                  <td>
                    <button
                      className="campaignName"
                      onClick={() =>
                        d.revisionStatus === 'DRAFT' ? open.mutate(d.id) : showSubmission(d)
                      }
                      disabled={open.isPending}
                    >
                      <b title={d.title}>{d.title}</b>
                      <span title={d.brief}>{d.brief || '暂无活动规则'}</span>
                    </button>
                  </td>
                  <td>
                    <span className="campaignBadge" data-status={d.revisionStatus}>
                      {statusLabels[d.revisionStatus]}
                    </span>
                  </td>
                  <td>V{d.revision}</td>
                  <td>
                    {d.publishedRevision ? (
                      <span className="activeRevision">V{d.publishedRevision}</span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    <time dateTime={d.updatedAt}>{timestamp(d.updatedAt, true)}</time>
                  </td>
                  <td>
                    <div className="campaignActions">
                      <CampaignActions
                        campaign={d}
                        edit={() => open.mutate(d.id)}
                        busy={open.isPending}
                        inspect={() => setAction(d)}
                      />
                      {d.canDelete && (
                        <button
                          className="deleteCampaign"
                          disabled={open.isPending}
                          onClick={() => {
                            remove.reset()
                            setDeleting(d)
                          }}
                        >
                          删除
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {!matches.length && (
                <tr>
                  <td colSpan={6}>
                    <div className="empty">
                      <b>没有匹配的营销活动</b>
                      <button className="clearFilters" onClick={clearFilters}>
                        清空筛选
                      </button>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </section>
      {open.isError && <p role="alert">无法读取草稿，请刷新后重试。</p>}
      {deleting && (
        <DeleteDialog
          heading="删除营销活动？"
          message={`将删除整个活动「${deleting.title}」（最新版本 V${deleting.revision}）。删除后无法在工作台恢复或继续发布，已有审批和执行记录将保留。`}
          busy={remove.isPending}
          error={remove.isError}
          close={() => setDeleting(null)}
          confirm={() => remove.mutate(deleting)}
        />
      )}
      {action && (
        <CampaignDialog
          campaign={action}
          user={id}
          close={(message) => {
            setAction(null)
            if (message) {
              setNotice(message)
              void queryClient.invalidateQueries({ queryKey: ['approvals', id] })
              void queryClient.invalidateQueries({ queryKey: ['activity', id] })
            }
            void campaigns.refetch()
          }}
        />
      )}
      {edit && (
        <DraftDialog
          user={id}
          original={edit}
          close={close}
          onSave={(saved, enter) => {
            setNotice('已保存「' + saved.title + '」')
            clearFilters()
            close()
            if (enter) location.hash = '/workflows/' + saved.id
          }}
        />
      )}
      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
    </>
  )
}

export function Workspace({
  who,
  onExit,
  exiting,
  exitFailed,
}: {
  who: Profile
  onExit: () => void
  exiting: boolean
  exitFailed: boolean
}) {
  useSessionActivity(!exiting)
  const canEdit = who.permissions.includes('workflow:manage-own')
  const [{ route, entry }, setNavigation] = useState({ route: location.hash, entry: 0 })
  const id = /^#\/workflows\/([0-9a-f-]{36})$/.exec(route)?.[1]
  const canReview = who.permissions.includes('approval:review')
  const canAccess = canEdit || canReview
  const admin = who.permissions.includes('admin:manage')
  const tab =
    admin && route === '#/settings'
      ? 'settings'
      : canAccess && route.startsWith('#/approvals')
        ? 'approvals'
        : canEdit && route.startsWith('#/executions')
          ? 'runs'
          : canEdit && route === '#/knowledge'
            ? 'knowledge'
            : route === '#/activity' || !canAccess
              ? 'history'
              : 'drafts'
  useEffect(() => {
    function navigate() {
      const next = location.hash
      // Selecting a snapshot replaces the URL in place. Reopening the original link is a new visit.
      if (next === route && !next.startsWith('#/approvals')) return
      if (
        id &&
        document.querySelector('[data-dirty="true"]') &&
        !window.confirm('有尚未保存的修改，确定离开吗？')
      ) {
        history.replaceState(null, '', '#/workflows/' + id)
        return
      }
      setNavigation((current) => ({ route: next, entry: current.entry + 1 }))
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [route, id])
  if (canEdit && id)
    return (
      <Suspense fallback={<main className="loading">正在打开编辑器…</main>}>
        <Editor key={id} id={id} user={who.id} />
      </Suspense>
    )
  return (
    <main className="workspace">
      <header className="top">
        <Brand />
        <nav>
          {canAccess && (
            <button aria-pressed={tab === 'drafts'} onClick={() => (location.hash = '')}>
              工作台
            </button>
          )}
          {canAccess && (
            <button
              aria-pressed={tab === 'approvals'}
              onClick={() => (location.hash = '/approvals')}
            >
              审批中心
            </button>
          )}
          {canEdit && (
            <button
              aria-pressed={tab === 'runs'}
              onClick={() => (location.hash = '/executions')}
            >
              执行中心
            </button>
          )}
          {canEdit && (
            <button
              aria-pressed={tab === 'knowledge'}
              onClick={() => (location.hash = '/knowledge')}
            >
              知识库
            </button>
          )}
        </nav>
        <ServiceStatus />
        <AvatarMenu key={entry} name={who.displayName} tab={tab} admin={admin} />
        <button
          className="exit"
          onClick={() => {
            location.hash = '/login'
            onExit()
          }}
          disabled={exiting}
          aria-label="退出登录"
          title="退出登录"
        >
          <LogOut size={17} />
          <span>退出登录</span>
        </button>
      </header>
      <div className="content">
        {exitFailed && <div role="alert">退出失败，请重试。</div>}
        {tab === 'settings' ? (
          <Suspense fallback={<div className="empty">读取设置…</div>}>
            <Settings />
          </Suspense>
        ) : tab === 'approvals' ? (
          <Suspense fallback={<div className="empty">读取申请…</div>}>
            <Approvals key={entry} who={who} route={route} />
          </Suspense>
        ) : canEdit && tab === 'runs' ? (
          <Suspense fallback={<div className="empty">读取执行记录…</div>}>
            <Runs user={who.id} route={route} key={route} />
          </Suspense>
        ) : tab === 'knowledge' ? (
          <Suspense fallback={<div className="empty">读取知识库…</div>}>
            <Knowledge who={who} />
          </Suspense>
        ) : tab === 'drafts' ? (
          <>
            {canEdit && <Campaigns id={who.id} />}
            {canReview && <ReviewTasks user={who.id} standalone={!canEdit} />}
          </>
        ) : (
          <Activity id={who.id} />
        )}
      </div>
    </main>
  )
}
