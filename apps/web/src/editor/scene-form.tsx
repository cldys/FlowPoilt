import { useEffect, useRef, useState, type FormEvent, type InputHTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import {
  registry,
  comparisons,
  type RehearsalScene,
  type WorkflowDefinition,
} from '@flowpilot/contracts'
import { Dialog } from './transfer'
import {
  eventNames,
  FieldError,
  newEvent,
  nextId,
  readScene,
  sceneDraft,
  triggerEvent,
  userRow,
  type EventRow,
} from './scene-form-data'
import './scene-form.css'

const date = { type: 'datetime-local', step: 1 }
const integer = { inputMode: 'numeric', placeholder: '0' } as const
const decimal = { inputMode: 'decimal' } as const
const actions = { coupon: '发券', points: '赠送积分', sms: '发送短信' }

function replaceAt<T>(rows: T[], index: number, value: T) {
  return rows.map((row, i) => (i === index ? value : row))
}

function controls<T>(prefix: string, row: T, apply: (value: T) => void) {
  type Key = keyof T & string
  return {
    input(key: Key, label: string, options: InputHTMLAttributes<HTMLInputElement> = {}) {
      const timestamp = options.type === date.type
      const value = String(row[key])
      return (
        <label>
          {label}
          <input
            {...options}
            name={prefix + key}
            value={
              timestamp && value
                ? new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 19)
                : value
            }
            onChange={(e) => {
              let next = e.target.value
              if (timestamp && next) next += (next.length === 16 ? ':00' : '') + '+08:00'
              apply({ ...row, [key]: next })
            }}
          />
        </label>
      )
    },
    select(key: Key, label: string, choices: Record<string, string>) {
      return (
        <label>
          {label}
          <select
            name={prefix + key}
            value={String(row[key])}
            onChange={(e) => apply({ ...row, [key]: e.target.value })}
          >
            {Object.entries(choices).map(([id, name]) => (
              <option value={id} key={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )
    },
  }
}

function Remove({
  name,
  remove,
  disabled = false,
}: {
  name: string
  remove: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      className="sceneRemove"
      aria-label={'删除' + name}
      title={
        disabled ? '请先更改引用该用户的事件和订单，至少保留一名用户和一笔事件' : '删除' + name
      }
      onClick={remove}
      disabled={disabled}
    >
      <Trash2 size={15} />
    </button>
  )
}

function Rewards({
  row,
  prefix,
  apply,
}: {
  row: EventRow
  prefix: string
  apply: (value: EventRow) => void
}) {
  const { input } = controls(prefix, row, apply)
  const edit = (actions: EventRow['actions']) => apply({ ...row, actions })
  function move(index: number, by: number) {
    const next = [...row.actions]
    next.splice(index + by, 0, ...next.splice(index, 1))
    edit(next)
  }
  return (
    <div className="sceneRewards">
      <label className="sceneCheck">
        <input
          name={prefix + 'check'}
          type="checkbox"
          checked={row.check}
          onChange={(e) => apply({ ...row, check: e.target.checked })}
        />
        设定预期
      </label>
      <span>
        {row.check
          ? '券额留空表示不发券，积分和短信填 0 表示不发。'
          : '未设业务预期，执行后可核对潜在风险。'}
      </span>
      {row.check && (
        <>
          <div className="sceneGrid sceneAmounts">
            {input('coupons', '券面额（元）', { placeholder: '多张用逗号分隔' })}
            {input('points', '预期积分', integer)}
            {input('entries', '入账次数', { ...integer, placeholder: '可不核对' })}
            {input('sms', '短信条数', integer)}
            {input('reason', '结束原因', { maxLength: 120, placeholder: '可不核对' })}
          </div>
          {row.path && (
            <div className="scenePath">
              预期路径 · {row.path.map((type) => registry[type].label).join(' → ')}
              <button type="button" onClick={() => apply({ ...row, path: undefined })}>
                取消路径核对
              </button>
            </div>
          )}
          <details open={row.actions.length > 0 || undefined}>
            <summary>
              动作顺序与时刻{row.actions.length ? ' · ' + row.actions.length + ' 步' : ''}
            </summary>
            <p>按发生顺序列出全部成功动作。时刻留空时只核对顺序。</p>
            {row.actions.map((action, i) => {
              const field = controls(prefix + 'action' + i + '.', action, (next) =>
                edit(replaceAt(row.actions, i, next)),
              )
              return (
                <div className="sceneGrid sceneAction" key={i}>
                  <strong>{i + 1}</strong>
                  {field.select('kind', '动作类型', actions)}
                  {field.input('at', '动作时刻', date)}
                  <button
                    type="button"
                    aria-label={'上移动作 ' + (i + 1)}
                    disabled={!i}
                    onClick={() => move(i, -1)}
                  >
                    <ArrowUp size={15} />
                  </button>
                  <button
                    type="button"
                    aria-label={'下移动作 ' + (i + 1)}
                    disabled={i === row.actions.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowDown size={15} />
                  </button>
                  <Remove
                    name={'动作 ' + (i + 1)}
                    remove={() => edit(row.actions.filter((_, j) => i !== j))}
                  />
                </div>
              )
            })}
            <button
              type="button"
              disabled={row.actions.length >= 100}
              onClick={() => edit([...row.actions, { kind: 'coupon', at: '' }])}
            >
              <Plus size={14} />
              添加动作
            </button>
          </details>
        </>
      )}
    </div>
  )
}

export function SceneForm({
  initial,
  definition,
  onSave,
  onChange,
  saving,
  failure,
  copyPending,
  onClose,
}: {
  initial?: RehearsalScene
  definition: WorkflowDefinition
  onSave: (scene: RehearsalScene) => void
  onChange: () => void
  saving: boolean
  failure: string
  copyPending?: () => void
  onClose: () => void
}) {
  const trigger = triggerEvent(definition)
  const [draft, setDraft] = useState(() => sceneDraft(trigger, initial))
  const [changed, setChanged] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const opener = useRef(document.activeElement)
  const { users, orders, events, startAt } = draft
  const userChoices = Object.fromEntries(
    users.map((u) => [u.key, [u.userId, u.name].filter(Boolean).join(' · ')]),
  )
  const usesOrders = definition.nodes.some(
    (n) =>
      n.type === 'paid' ||
      n.type === 'orders' ||
      n.type === 'classify' ||
      (n.type === 'condition' &&
        comparisons(n.config.when).some((c) => c.field.endsWith('.totalFen'))),
  )
  const types = usesOrders
    ? eventNames
    : Object.fromEntries(Object.entries(eventNames).filter(([type]) => type !== 'order.paid'))
  const hasExpected = events.some((e) => e.type === trigger && e.check)
  useEffect(() => {
    form.current?.querySelector('input')?.focus()
    return () => {
      if (opener.current instanceof HTMLElement) opener.current.focus()
    }
  }, [])

  function clearError() {
    if (!error) return
    setError('')
    form.current?.querySelector('[aria-invalid]')?.removeAttribute('aria-invalid')
  }
  function update(patch: Partial<typeof draft>, input = true) {
    if (saving) return
    onChange()
    clearError()
    setDraft({ ...draft, ...patch })
    if (input && hasExpected) {
      setChanged(true)
      setConfirmed(false)
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    clearError()
    let scene: RehearsalScene
    try {
      scene = readScene(draft, trigger, initial)
      if (changed && hasExpected && !confirmed)
        throw new FieldError('confirm', '输入已变更，请重新核对预期。')
    } catch (err) {
      if (!(err instanceof FieldError)) throw err
      const field = form.current?.elements.namedItem(err.field)
      if (field instanceof HTMLElement) {
        const details = field.closest('details')
        if (details) details.open = true
        field.setAttribute('aria-invalid', 'true')
        field.focus()
        field.scrollIntoView({ block: 'center' })
      }
      setError(err.message)
      return
    }
    onSave(scene)
  }
  const meta = controls('', draft, (next) => update(next, false))
  const state = controls('', draft, update)
  function addEvent() {
    const previous = events.at(-1)!
    const next = newEvent(
      trigger,
      previous.user,
      previous.occurredAt || startAt,
      events,
      orders,
    )
    update({ events: [...events, next] })
  }
  function addUser() {
    const userId = nextId(
      'U',
      users.flatMap((u) => [u.key, u.userId]),
    )
    update({ users: [...users, userRow({ userId, isMember: true })] })
  }
  function addOrder() {
    const orderId = nextId(
      'H',
      [...orders, ...events].map((o) => o.orderId),
    )
    update({
      orders: [...orders, { orderId, user: users[0]!.key, amount: '0', occurredAt: startAt }],
    })
  }
  return createPortal(
    <Dialog title={initial ? '编辑场景' : '手动添加场景'} close={onClose}>
      <form className="sceneForm" onSubmit={submit} noValidate ref={form}>
        <div className="sceneScroll" inert={saving}>
          <div className="sceneGrid sceneIntro">
            {meta.input('name', '场景名称', {
              maxLength: 120,
              placeholder: '例如，刚好达到参与门槛',
            })}
            {meta.input('purpose', '检查目的', {
              maxLength: 300,
              placeholder: '例如，确认处于临界值的用户走哪条分支',
            })}
            {meta.input('angles', '检查角度', { placeholder: '选填，多项用逗号分隔' })}
          </div>
          <div className="sceneHeading">
            <h3>模拟用户与起始数据</h3>
            <span>以下均为北京时间，精确到秒</span>
          </div>
          <div className="sceneGrid sceneStart">
            {state.input('startAt', '预演起点', date)}
            {definition.nodes.some((n) => n.type === 'coupon') &&
              state.input('stock', '每种券的初始库存（张）', integer)}
          </div>
          {users.map((u, i) => {
            const { input, select } = controls('user' + i + '.', u, (next) =>
              update({ users: replaceAt(users, i, next) }),
            )
            const name = '用户 ' + (i + 1)
            return (
              <fieldset key={u.key} aria-label={name}>
                <div className="sceneGrid sceneUser">
                  {input('userId', '用户编号', { maxLength: 80 })}
                  {input('name', '用户姓名', { maxLength: 120, placeholder: '可用模拟昵称' })}
                  {select('membership', '会员身份', { member: '会员', guest: '非会员' })}
                  {input('level', '会员等级', integer)}
                  {input('points', '初始积分', integer)}
                  <Remove
                    name={name}
                    disabled={
                      users.length === 1 || [...orders, ...events].some((o) => o.user === u.key)
                    }
                    remove={() => update({ users: users.filter((row) => row !== u) })}
                  />
                </div>
                <details open={!!(u.registeredAt || u.lastLogin) || undefined}>
                  <summary>注册与登录时间</summary>
                  <div className="sceneGrid sceneDates">
                    {input('registeredAt', '注册时间', date)}
                    {input('lastLogin', '上次登录', date)}
                    <span>不填则使用预演起点。</span>
                  </div>
                </details>
              </fieldset>
            )
          })}
          {orders.map((o, i) => {
            const { input, select } = controls('order' + i + '.', o, (next) =>
              update({ orders: replaceAt(orders, i, next) }),
            )
            const name = '历史订单 ' + (i + 1)
            return (
              <fieldset key={i} aria-label={name}>
                <div className="sceneGrid sceneHistory">
                  <strong>{name}</strong>
                  {select('user', '下单用户', userChoices)}
                  {input('orderId', '订单编号', { maxLength: 80 })}
                  {input('occurredAt', '支付时间', date)}
                  {input('amount', '实付（元）', decimal)}
                  <Remove
                    name={name}
                    remove={() => update({ orders: orders.filter((row) => row !== o) })}
                  />
                </div>
              </fieldset>
            )
          })}
          <div className="sceneAdd">
            <button type="button" onClick={addUser} disabled={users.length >= 100}>
              <Plus size={14} />
              添加用户
            </button>
            {usesOrders && (
              <button type="button" onClick={addOrder} disabled={orders.length >= 500}>
                <Plus size={14} />
                添加历史订单
              </button>
            )}
          </div>
          <div className="sceneHeading">
            <h3>事件时间线</h3>
            <span>{eventNames[trigger]}触发流程，同一时刻按列表顺序处理。</span>
          </div>
          {events.map((row, i) => {
            const prefix = 'event' + i + '.'
            const replace = (next: EventRow, input = true) =>
              update({ events: replaceAt(events, i, next) }, input)
            const { input, select } = controls(prefix, row, (next) => {
              if (next.type === 'order.paid' && row.type !== next.type && !next.orderId)
                next.orderId = nextId(
                  'O',
                  [...events, ...orders].map((o) => o.orderId),
                )
              replace(next)
            })
            const name = '事件 ' + (i + 1)
            return (
              <fieldset key={i} aria-label={name} className="sceneEvent">
                <div className="sceneEventTitle">
                  <strong>{name}</strong>
                  <span>{row.type === trigger ? '触发流程' : '辅助事件，不单独计分'}</span>
                  <Remove
                    name={name}
                    disabled={events.length === 1}
                    remove={() => update({ events: events.filter((e) => e !== row) })}
                  />
                </div>
                <div className="sceneGrid sceneEventLine">
                  {input('eventId', '事件编号', { maxLength: 80 })}
                  {select('type', '事件类型', row.type === 'order.paid' ? eventNames : types)}
                  {select('user', '参与用户', userChoices)}
                  {input('occurredAt', '发生时间', date)}
                  {row.type === 'order.paid' && (
                    <>
                      {input('orderId', '订单编号', { maxLength: 80 })}
                      {input('amount', '实付（元）', decimal)}
                    </>
                  )}
                </div>
                {row.type === trigger && (
                  <Rewards row={row} prefix={prefix} apply={(next) => replace(next, false)} />
                )}
              </fieldset>
            )
          })}
          <button type="button" onClick={addEvent} disabled={events.length >= 100}>
            <Plus size={14} />
            添加事件
          </button>
        </div>
        <footer>
          <div>
            {(error || failure) && <p role="alert">{error || failure}</p>}
            {changed && hasExpected ? (
              <label className="sceneCheck">
                <input
                  name="confirm"
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => {
                    clearError()
                    setConfirmed(e.target.checked)
                  }}
                />
                输入已变更，我已重新核对预期
              </label>
            ) : (
              !error && (
                <span>
                  {users.length} 名用户 · {events.length} 笔事件
                  {!hasExpected && ' · 未设业务预期'}
                </span>
              )
            )}
          </div>
          <button type="button" className="secondary" onClick={onClose}>
            取消
          </button>
          {copyPending && (
            <button type="button" disabled={saving} onClick={copyPending}>
              将修改另存为新组
            </button>
          )}
          <button type="submit" className="primary" disabled={saving}>
            保存场景
          </button>
        </footer>
      </form>
    </Dialog>,
    document.querySelector('.editor') ?? document.body,
  )
}
