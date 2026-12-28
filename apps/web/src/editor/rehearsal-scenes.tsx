import { useState } from 'react'
import { Copy, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import {
  sameRehearsalRules,
  type Expectation,
  type RehearsalScene,
  type RehearsalSetSnapshot,
  type SimulationEvent,
  type WorkflowDefinition,
} from '@flowpilot/contracts'
import { eventNames, triggerEvent } from './scene-form-data'
import { time } from './rehearsal-history'
import { Dialog } from './transfer'

export const behavior = (e: SimulationEvent) =>
  e.type === 'order.paid' ? '支付 ' + e.paidAmountFen / 100 + ' 元' : eventNames[e.type]
export function reward(e: Expectation) {
  return (
    [
      ...e.couponsFen.map((n) => n / 100 + ' 元券'),
      e.points && e.points + ' 积分',
      e.sms && e.sms + ' 条短信',
      e.reason,
    ]
      .filter(Boolean)
      .join(' · ') || '不发放'
  )
}
export function SceneDetail({ scene }: { scene: RehearsalScene }) {
  const { events, expected, initialState } = scene.sample
  return (
    <>
      <p>
        {scene.purpose} · 库存 {initialState.openingStock} 张 · {scene.origin}
      </p>
      {events.map((e) => {
        const user = initialState.users.find((u) => u.userId === e.userId)
        const want = expected?.find((a) => a.eventId === e.eventId)
        return (
          <div key={e.eventId}>
            {time(e.occurredAt)}　{user?.name ?? e.userId} ·{' '}
            {user?.isMember ? '会员' : '非会员'}　{behavior(e)} →{' '}
            {want ? reward(want) : expected ? '辅助事件' : '仅观察'}
            {want?.actions?.map((a, i) => (
              <small key={i}>
                　{a.at ? time(a.at) : ''}{' '}
                {{ points: '积分', coupon: '发券', sms: '短信' }[a.kind]}
              </small>
            ))}
          </div>
        )
      })}
    </>
  )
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
  brief: string
  definition: WorkflowDefinition
  selected: string[]
  select: (ids: string[]) => void
  edit: (scene?: RehearsalScene) => void
  save: (scenes: RehearsalScene[], name?: string, copy?: boolean, brief?: string) => void
  generate: (target?: RehearsalScene) => void
  remove: (id: string) => void
  start: (debug?: boolean) => void
  disabled: boolean
  busy: boolean
  undo?: () => void
}
export function SceneTable({
  set,
  brief,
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
  const changed = !set.brief.trim() || !sameRehearsalRules(brief, set.brief)
  const [dialog, show] = useState('')
  const [name, rename] = useState(set.name)
  const observed = rows.filter((s) => !s.sample.expected).length
  const blocked =
    busy || disabled || !rows.length || rows.some((s) => unsuitable(s, definition))
  const full = scenes.length >= 50
  const begin = (debug = false) => {
    if (observed) show(debug ? '调试观察' : '观察执行')
    else start(debug)
  }
  return (
    <>
      <div className="rhLine">
        <b>{set.name}</b>
        <small>
          第 {set.version} 版 · 已保存 {time(set.createdAt)}
        </small>
        <button disabled={busy} onClick={() => show('场景集改名')}>
          改名
        </button>
        <button
          disabled={busy}
          onClick={() => save(scenes, set.name.slice(0, 115) + ' 副本', true)}
        >
          复制整组
        </button>
        <span className="rhFill" />
        {undo && (
          <button disabled={busy} onClick={undo}>
            撤销删除
          </button>
        )}
        <button disabled={busy || full} onClick={() => edit()}>
          手动添加
        </button>
        <button disabled={busy || full} onClick={() => generate()}>
          补充生成
        </button>
      </div>
      <div className="rhScroll">
        <div className={changed ? 'rhWarning' : 'rhBasis'}>
          预演依据 · {set.brief || '原规则未知'}
          {changed && (
            <>
              　当前活动 · {brief || '缺少原文'}。涉及 {scenes.map((s) => s.name).join('、')}
              ，请逐项核对。
              {brief.trim() && (
                <button disabled={busy} onClick={() => show('核对并更新')}>
                  核对并更新
                </button>
              )}
            </>
          )}
        </div>
        <table>
          <thead>
            <tr>
              <th>
                <input
                  aria-label="全选场景"
                  type="checkbox"
                  checked={rows.length === scenes.length}
                  onChange={(e) => select(e.target.checked ? scenes.map((s) => s.id) : [])}
                />
              </th>
              <th>场景与目的</th>
              <th>模拟行为</th>
              <th>应有结果</th>
              <th>检查重点</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {scenes.map((s) => (
              <tr key={s.id}>
                <td>
                  <input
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
                  <details>
                    <summary>{s.name}</summary>
                    <SceneDetail scene={s} />
                  </details>
                  <small>{s.origin}</small>
                  {unsuitable(s, definition) && (
                    <div className="rhWarning">{unsuitable(s, definition)}</div>
                  )}
                </td>
                <td>{s.sample.events.map(behavior).join(' → ')}</td>
                <td>{s.sample.expected?.map(reward).join(' → ') ?? '仅观察'}</td>
                <td>{s.angles.join('、') || s.purpose}</td>
                <td>
                  <div className="rhActions">
                    {(
                      [
                        ['编辑', Pencil, () => edit(s), false],
                        [
                          '复制',
                          Copy,
                          () =>
                            save([
                              ...scenes,
                              {
                                ...s,
                                id: crypto.randomUUID(),
                                name: s.name.slice(0, 114) + ' 副本',
                                origin: '手工复制',
                              },
                            ]),
                          full,
                        ],
                        ['重新生成', RefreshCw, () => generate(s), false],
                        ['删除', Trash2, () => remove(s.id), scenes.length === 1],
                      ] as const
                    ).map(([label, Icon, action, off]) => (
                      <button
                        key={label}
                        title={label + ' ' + s.name}
                        aria-label={label + ' ' + s.name}
                        onClick={action}
                        disabled={busy || off}
                      >
                        <Icon size={15} />
                      </button>
                    ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <footer className="rhBar">
        <b>
          选中 {rows.length} 个场景，共 {rows.reduce((n, s) => n + s.sample.events.length, 0)}{' '}
          笔事件
        </b>
        <small>
          {observed ? observed + ' 个仅观察 · ' : ''}
          {changed ? '本轮仅作对照，不作为当前规则结论' : '开始即确认所选场景和预期'}
        </small>
        <span className="rhFill" />
        <button
          disabled={blocked || rows.length !== 1}
          title="仅选择一个场景即可调试"
          onClick={() => begin(true)}
        >
          高级调试
        </button>
        <button className="primary" disabled={blocked} onClick={() => begin()}>
          {changed ? '按原依据预演' : '开始预演'}
        </button>
      </footer>
      {dialog && (
        <Dialog title={dialog} close={() => show('')}>
          {dialog === '场景集改名' ? (
            <>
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
                  show('')
                }}
              >
                保存名称
              </button>
            </>
          ) : dialog === '核对并更新' ? (
            <>
              <p>原依据 · {set.brief || '未知'}</p>
              <p>当前 · {brief}</p>
              <div className="rhCandidate">
                {scenes.map((s) => (
                  <SceneDetail key={s.id} scene={s} />
                ))}
              </div>
              <button
                disabled={busy}
                onClick={() => {
                  save(scenes, set.name, false, brief)
                  show('')
                }}
              >
                已逐项核对，沿用预期并另存新版
              </button>
            </>
          ) : (
            <>
              <p>{observed} 个场景未设预期，只记录执行事实。可返回补齐预期。</p>
              <button onClick={() => show('')}>返回核对</button>
              <button
                onClick={() => {
                  start(dialog === '调试观察')
                  show('')
                }}
              >
                继续观察
              </button>
            </>
          )}
        </Dialog>
      )}
    </>
  )
}
