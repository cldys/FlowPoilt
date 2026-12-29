import { Fragment, useState } from 'react'
import { ChevronDown, ChevronRight, Copy, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import {
  registry,
  caseExpectations,
  focusedSceneOrigin,
  workflowDefinition,
  type Expectation,
  type RehearsalScene,
  type RehearsalSetSnapshot,
  type SimulationEvent,
  type WorkflowDefinition,
} from '@flowpilot/contracts'
import { eventNames, remainingUncertainties, triggerEvent } from './scene-form-data'
import { time } from './rehearsal-history'
import { Dialog } from './transfer'

export function revealCase(button: HTMLButtonElement) {
  const row = button.closest('tr')
  requestAnimationFrame(() => row?.scrollIntoView({ block: 'start' }))
}

export const behavior = (e: SimulationEvent) =>
  e.type === 'order.paid' ? '支付 ' + e.paidAmountFen / 100 + ' 元' : eventNames[e.type]

// A carried answer must update the source labels alongside the previewed values.
export function effectiveScene(
  scene: RehearsalScene,
  carried: Parameters<typeof caseExpectations>[1],
): RehearsalScene {
  if (!carried?.length || scene.expectationSource !== 'ai') return scene
  const expected = caseExpectations(scene, carried)
  if (!expected) return scene
  const resolved = carried.some(
    (c) => c.eventId === scene.risk?.eventId && c.field === scene.risk?.field,
  )
  return {
    ...scene,
    sample: { ...scene.sample, expected },
    uncertainFields: remainingUncertainties(scene, expected, carried),
    editedFields: [
      ...(scene.editedFields ?? []),
      ...carried.map(({ eventId, field }) => ({ eventId, field })),
    ],
    ...(resolved && { question: undefined, risk: undefined }),
  }
}

export function expectationBasis(scene: RehearsalScene, eventId?: string) {
  const fields = scene.uncertainFields?.filter((e) => !eventId || e.eventId === eventId)
  const labels = { couponsFen: '发券', points: '积分', sms: '短信', reason: '结束结果' }
  const suggestions = [...new Set(fields?.map((e) => labels[e.field]))]
  const edited = scene.editedFields?.some((e) => !eventId || e.eventId === eventId)
  return [
    fields ? '流程规则' : 'AI 建议',
    suggestions.length && 'AI 建议（' + suggestions.join('、') + '）',
    edited && '人工调整',
  ]
    .filter(Boolean)
    .join(' · ')
}

function needsConfirmation(scene: RehearsalScene, id?: string) {
  return (
    (scene.risk && (!id || scene.risk.eventId === id)) ||
    scene.uncertainFields?.some((e) => !id || e.eventId === id)
  )
}

export function reward(e: Expectation) {
  const benefits = [
    ...e.couponsFen.map((n) => n / 100 + ' 元券'),
    e.points && e.points + ' 积分',
    e.sms && e.sms + ' 条短信',
  ]
    .filter(Boolean)
    .join(' · ')
  return [benefits || '不发放', e.reason].filter(Boolean).join(' · ')
}
const actionTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})
function sinceLogin(start: string, last: string) {
  const elapsed = Math.floor((Date.parse(start) - Date.parse(last)) / 1000)
  if (elapsed === 0) return '刚刚登录'
  if (elapsed < 0) return '上次登录 ' + time(last)
  return (
    '距上次登录 ' +
    [
      [Math.floor(elapsed / 86400), '天'],
      [Math.floor(elapsed / 3600) % 24, '小时'],
      [Math.floor(elapsed / 60) % 60, '分钟'],
      [elapsed % 60, '秒'],
    ]
      .filter(([n]) => n)
      .map(([n, unit]) => n + ' ' + unit)
      .join(' ')
  )
}
const checkLabels = {
  business: '业务结果',
  stock: '库存检查',
  timing: '等待时刻',
  recipient: '领取对象',
  points: '积分检查',
}
function userSummary(scene: RehearsalScene, definition?: WorkflowDefinition) {
  const { users, openingStock } = scene.sample.initialState
  const first = users[0]!
  const labels = [
    users.length === 1 ? (first.isMember ? '会员' : '非会员') : users.length + ' 名用户',
  ]
  if (users.length === 1 && first.level !== undefined) labels.push('LV' + first.level)
  if (users.length === 1 && first.lastLogin)
    labels.push(sinceLogin(scene.sample.initialState.startAt, first.lastLogin))
  if (definition?.nodes.some((n) => n.type === 'coupon'))
    labels.push('库存 ' + openingStock + ' 张')
  return labels.join(' · ')
}
export function FocusedScene({ origin }: { origin: string }) {
  return origin.startsWith(focusedSceneOrigin) ? (
    <small className="rhFocused">指定场景</small>
  ) : null
}

export function CaseInput({
  scene,
  definition,
}: {
  scene: RehearsalScene
  definition: WorkflowDefinition
}) {
  const { events } = scene.sample
  const multiple = scene.sample.initialState.users.length > 1
  return (
    <>
      {userSummary(scene, definition)}
      {events.slice(0, 2).map((event) => (
        <small key={event.eventId}>
          {actionTime.format(Date.parse(event.occurredAt))} · {multiple && event.userId + ' · '}
          {behavior(event)}
        </small>
      ))}
      {events.length > 2 && <small>共 {events.length} 笔事件，详见详情</small>}
    </>
  )
}

export function CaseValues({ values }: { values: Expectation[] }) {
  return (
    <>
      {values.slice(0, 2).map((e) => (
        <div key={e.eventId}>
          {values.length > 1 && (
            <span>
              {e.userId} · {e.orderId ?? e.eventId} ·{' '}
            </span>
          )}
          {reward(e)}
        </div>
      ))}
      {values.length > 2 && <small>共 {values.length} 笔，详见详情</small>}
    </>
  )
}

export function SceneDetail({
  scene,
  definition,
  result,
}: {
  scene: RehearsalScene
  definition?: WorkflowDefinition
  result?: boolean
}) {
  const { events, expected, initialState } = scene.sample
  const node = definition?.nodes.find((n) => n.id === scene.targetNodeId)
  return (
    <div className="rhSceneDetail">
      <div>
        {scene.purpose} · {scene.origin}
      </div>
      <small>
        检查依据 ·{' '}
        {scene.expectationSource === 'ai'
          ? expectationBasis(scene)
          : expected
            ? '场景预期'
            : scene.check
              ? checkLabels[scene.check]
              : '执行记录与业务确认'}
        {node && ' · ' + registry[node.type].label + '（' + node.id + '）'}
        {scene.angles.length > 0 && ' · ' + scene.angles.join('、')}
      </small>
      {!result && scene.question && <div>待确认 · {scene.question}</div>}
      <div>
        起点 {time(initialState.startAt)} · {userSummary(scene, definition)} · 北京时间
      </div>
      {initialState.users.map((u) => (
        <small key={u.userId}>
          {u.name ? u.name + '（' + u.userId + '）' : u.userId} ·{' '}
          {u.isMember ? '会员' : '非会员'}
          {u.level !== undefined && ' · LV' + u.level}
          {u.points !== undefined && ' · 初始 ' + u.points + ' 积分'}
          {u.registeredAt && ' · 注册 ' + time(u.registeredAt)}
          {u.lastLogin && ' · 上次登录 ' + time(u.lastLogin)}
        </small>
      ))}
      {initialState.orders?.map((o) => (
        <small key={o.orderId}>
          历史订单 {o.orderId} · {o.userId} · {time(o.occurredAt)} 支付 {o.paidAmountFen / 100}{' '}
          元
        </small>
      ))}
      {events.map((e) => {
        const want = expected?.find((a) => a.eventId === e.eventId)
        const aux = definition && e.type !== triggerEvent(definition)
        const end = want?.endNodeId && definition?.nodes.find((n) => n.id === want.endNodeId)
        return (
          <div key={e.eventId}>
            {time(e.occurredAt)}　{e.userId} · {behavior(e)}
            {e.type === 'order.paid' && '（' + e.orderId + '）'}
            {want ? ' → 预期 ' + reward(want) : aux ? ' · 辅助事件' : ''}
            {want &&
              scene.expectationSource === 'ai' &&
              (expected?.length ?? 0) > 1 &&
              ' · ' + expectationBasis(scene, e.eventId)}
            {!result && want && needsConfirmation(scene, e.eventId) && (
              <span className="rhRisk"> · 待确认</span>
            )}
            {want?.endNodeId && (
              <small>
                预期结束节点 ·{' '}
                {want.reason ?? (end && end.type === 'end' ? end.config.reason : '原节点')}（
                {want.endNodeId}）
              </small>
            )}
            {want?.path && (
              <small>
                预期路径 · {want.path.map((type) => registry[type].label).join(' → ')}
              </small>
            )}
            {want?.pointEntries !== undefined && (
              <small>预期积分入账 {want.pointEntries} 次</small>
            )}
            {want?.actions?.map((a, i) => (
              <small key={i}>
                　{a.at ? time(a.at) : ''}{' '}
                {{ coupon: '发券', sms: '短信', points: '积分' }[a.kind]}
              </small>
            ))}
          </div>
        )
      })}
    </div>
  )
}
function changedConfig(source: WorkflowDefinition, now: WorkflowDefinition) {
  const before = workflowDefinition.safeParse(source)
  const after = workflowDefinition.safeParse(now)
  if (!after.success || !before.success) return []
  const changes = new Set<string>()
  const labels = (node: WorkflowDefinition['nodes'][number]) => registry[node.type].label
  for (const n of before.data.nodes) {
    const updated = after.data.nodes.find((x) => x.id === n.id)
    if (!updated) changes.add('删除' + labels(n))
    else if (JSON.stringify(n) !== JSON.stringify(updated))
      changes.add('调整' + labels(updated))
  }
  for (const n of after.data.nodes)
    if (!source.nodes.some((x) => x.id === n.id)) changes.add('新增' + labels(n))
  if (JSON.stringify(before.data.edges) !== JSON.stringify(after.data.edges))
    changes.add('调整连线')
  return [...changes]
}
export function unsuitable(scene: RehearsalScene, definition: WorkflowDefinition) {
  const { events, expected } = scene.sample
  const triggers = events.filter((e) => e.type === triggerEvent(definition))
  if (!triggers.length) return '没有匹配的触发事件'
  if (
    expected &&
    (triggers.length !== expected.length ||
      triggers.some((e) => !expected.some((w) => w.eventId === e.eventId)))
  )
    return '触发条件已变，请核对每笔预期'
}
type Props = {
  set: RehearsalSetSnapshot
  unsaved?: boolean
  definition: WorkflowDefinition
  selected: string[]
  select: (ids: string[]) => void
  edit: (scene: RehearsalScene) => void
  save: (scenes: RehearsalScene[], name?: string, copy?: boolean) => void
  generate: (target?: RehearsalScene) => void
  remove: (id: string) => void
  start: (debug?: boolean) => void
  disabled: boolean
  busy: boolean
  undo?: () => void
}
export function SceneTable({
  set,
  unsaved,
  definition,
  selected,
  select,
  edit,
  save,
  generate,
  remove,
  start,
  disabled,
  busy,
  undo,
}: Props) {
  const { scenes } = set
  const rows = scenes.filter((s) => selected.includes(s.id))
  const changes = set.sourceDefinition ? changedConfig(set.sourceDefinition, definition) : []
  const [renaming, show] = useState(false)
  const [name, rename] = useState(set.name)
  const [opened, open] = useState<string>()
  const [moreActions, toggleActions] = useState(false)
  const blocked =
    busy || disabled || unsaved || !rows.length || rows.some((s) => unsuitable(s, definition))
  const full = scenes.length >= 50
  const available = scenes.filter((s) => !unsuitable(s, definition))
  const { generation } = set
  return (
    <>
      <div className="rhLine">
        <b className="rhSetName" title={set.name}>
          {set.name}
        </b>
        <small>
          {unsaved
            ? busy
              ? '正在保存…'
              : '保存未完成'
            : '第 ' + set.version + ' 版 · 已保存 ' + time(set.createdAt)}
        </small>
        {generation && (
          <strong>
            已生成 {generation.valid} / {generation.requested} 个
          </strong>
        )}
        {!unsaved && (
          <>
            <span className="rhFill" />
            {scenes.some((s) => s.expectationSource === 'ai') && (
              <small>预期可编辑，待确认项可在执行后核对</small>
            )}
            {undo && (
              <button disabled={busy} onClick={undo}>
                撤销删除
              </button>
            )}
            <button disabled={busy || full || disabled} onClick={() => generate()}>
              补充场景
            </button>
          </>
        )}
      </div>
      <div className="rhScroll">
        {generation?.notice && <div className="rhBasis">{generation.notice}</div>}
        {changes.length > 0 && (
          <div className="rhWarning">
            流程已变化 · {changes.join('、')}。可用原输入在当前流程复测，或补充新场景。
          </div>
        )}
        {available.length < scenes.length && (
          <div className="rhWarning">
            {scenes.length - available.length} 个场景与当前触发方式不兼容。
            {available.length > 0 && (
              <button
                disabled={busy || unsaved}
                onClick={() => select(available.map((s) => s.id))}
              >
                只选兼容场景
              </button>
            )}
          </div>
        )}
        <table className="rhScenes">
          <thead>
            <tr>
              <th>
                <input
                  disabled={busy || unsaved}
                  aria-label="全选场景"
                  type="checkbox"
                  checked={rows.length === scenes.length}
                  onChange={(e) => select(e.target.checked ? scenes.map((s) => s.id) : [])}
                />
              </th>
              <th>用例</th>
              <th>输入</th>
              <th>预期结果</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {scenes.map((s) => {
              const more = opened === s.id
              const carried = set.carried?.filter((c) => c.sceneId === s.id) ?? []
              const effective = effectiveScene(s, carried)
              const { expected } = effective.sample
              const toggle = (event: React.MouseEvent<HTMLButtonElement>) => {
                if (!more) revealCase(event.currentTarget)
                open(more ? undefined : s.id)
              }
              return (
                <Fragment key={s.id}>
                  <tr>
                    <td>
                      <input
                        disabled={busy || unsaved}
                        aria-label={'选择 ' + s.name}
                        type="checkbox"
                        checked={selected.includes(s.id)}
                        onChange={(e) =>
                          select(
                            e.target.checked
                              ? [...selected, s.id]
                              : selected.filter((id) => id !== s.id),
                          )
                        }
                      />
                    </td>
                    <td>
                      <button
                        className="rhExpand"
                        title={more ? '收起详情' : '查看详情'}
                        aria-expanded={more}
                        onClick={toggle}
                      >
                        {more ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                        <span>{s.name}</span>
                      </button>
                      <FocusedScene origin={s.origin} />
                      {needsConfirmation(effective) && <small className="rhRisk">待确认</small>}
                      {unsuitable(s, definition) && (
                        <div className="rhWarning">{unsuitable(s, definition)}</div>
                      )}
                    </td>
                    <td>
                      <CaseInput scene={s} definition={definition} />
                    </td>
                    <td>
                      {expected ? (
                        <CaseValues values={expected} />
                      ) : (
                        !carried.length &&
                        (s.check && s.check !== 'business'
                          ? checkLabels[s.check]
                          : '业务意图待核实')
                      )}
                      {s.expectationSource === 'ai' && !carried.length && (
                        <small>{expectationBasis(s)}</small>
                      )}
                      {carried.map((x, i) => (
                        <small key={i}>沿用已确认预期 · {x.label}</small>
                      ))}
                    </td>
                    <td>
                      <div className="rhActions">
                        <button aria-expanded={more} onClick={toggle}>
                          {more ? '收起' : '详情'}
                        </button>
                        {!unsaved && (
                          <button
                            aria-label={'编辑 ' + s.name}
                            disabled={busy}
                            onClick={() => edit(effective)}
                          >
                            <Pencil size={14} />
                            编辑
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {more && (
                    <tr>
                      <td colSpan={5}>
                        <SceneDetail
                          scene={effective}
                          definition={set.sourceDefinition ?? definition}
                        />
                        {!unsaved && (
                          <div className="rhActions">
                            {(
                              [
                                [
                                  '复制',
                                  Copy,
                                  () =>
                                    save([
                                      ...scenes,
                                      {
                                        ...effective,
                                        id: crypto.randomUUID(),
                                        name: s.name.slice(0, 114) + ' 副本',
                                        origin: '手工复制',
                                      },
                                    ]),
                                  full,
                                ],
                                ['重新生成', RefreshCw, () => generate(s), disabled],
                                ['删除', Trash2, () => remove(s.id), scenes.length === 1],
                              ] as const
                            ).map(([label, Icon, action, off]) => (
                              <button
                                key={label}
                                title={label + ' ' + s.name}
                                aria-label={label + ' ' + s.name}
                                onClick={action}
                                disabled={busy || unsaved || off}
                              >
                                <Icon size={15} />
                                {label}
                              </button>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      <footer className="rhBar">
        <b>
          选中 {rows.length} 个场景，共 {rows.reduce((n, s) => n + s.sample.events.length, 0)}{' '}
          笔事件
        </b>
        <small>北京时间 · 各用例独立执行</small>
        <span className="rhFill" />
        {!unsaved && (
          <button aria-expanded={moreActions} onClick={() => toggleActions(!moreActions)}>
            更多操作
            <ChevronDown size={14} />
          </button>
        )}
        {moreActions && !unsaved && (
          <>
            <button disabled={busy} onClick={() => show(true)}>
              改名
            </button>
            <button
              disabled={busy}
              onClick={() => save(scenes, set.name.slice(0, 115) + ' 副本', true)}
            >
              复制整组
            </button>
            <button
              disabled={blocked || rows.length !== 1}
              title="仅选择一个场景即可调试"
              onClick={() => start(true)}
            >
              高级调试
            </button>
          </>
        )}
        <button className="primary" disabled={blocked} onClick={() => start()}>
          执行用例（{rows.length}）
        </button>
      </footer>
      {renaming && (
        <Dialog title="场景集改名" close={() => show(false)}>
          <input
            aria-label="场景集名称"
            value={name}
            onChange={(e) => rename(e.target.value)}
            maxLength={120}
          />
          <button
            disabled={!name.trim() || busy}
            onClick={() => {
              save(scenes, name)
              show(false)
            }}
          >
            保存名称
          </button>
        </Dialog>
      )}
    </>
  )
}
