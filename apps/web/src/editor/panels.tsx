import { useRef, useState } from 'react'
import {
  Search,
  Trash2,
  UserRoundPlus,
  ReceiptText,
  MousePointerClick,
  Split,
  Timer,
  CalendarClock,
  Contact,
  ShoppingBag,
  Ticket,
  Coins,
  MessageSquareText,
  Sparkles,
  Tags,
  CircleStop,
  Plus,
  CircleAlert,
  X,
} from 'lucide-react'
import {
  registry,
  nodeTypes,
  upstream,
  type NodeType,
  type WorkflowNode,
  type Variables,
  type WorkflowDocument,
  type Problem,
} from '@flowpilot/contracts'
import {
  describe,
  periods,
  limits,
  units,
  portLabel,
  connect,
  type EditorStore,
  fieldLabel,
} from './model'
import { NumberField, Rules } from './conditions'

const icons = {
  register: UserRoundPlus,
  paid: ReceiptText,
  manual: MousePointerClick,
  condition: Split,
  delay: Timer,
  until: CalendarClock,
  user: Contact,
  orders: ShoppingBag,
  coupon: Ticket,
  points: Coins,
  sms: MessageSquareText,
  copy: Sparkles,
  classify: Tags,
  end: CircleStop,
}
export const colors = {
  触发: '#07836d',
  条件: '#d17a12',
  时间: '#4375c3',
  数据: '#2675d4',
  营销动作: '#6548dc',
  AI: '#bd4895',
  结束: '#626d86',
}
export function Glyph({ type }: { type: NodeType }) {
  const Icon = icons[type]
  const tone = colors[registry[type].group]
  return (
    <span className="glyph" style={{ color: tone, backgroundColor: tone + '14' }}>
      <Icon size={17} />
    </span>
  )
}
export function Palette({
  add,
  count,
  close,
  readOnly,
}: {
  add: (type: NodeType) => void
  count: number
  close: () => void
  readOnly: boolean
}) {
  const [q, setQ] = useState('')
  const groups = [...new Set(nodeTypes.map((k) => registry[k].group))]
  const list = nodeTypes.filter((k) =>
    (registry[k].label + registry[k].group).toLowerCase().includes(q.trim().toLowerCase()),
  )
  return (
    <aside className="palette">
      <div className="panelTitle">
        <h2>节点库</h2>
        <span>14</span>
        <button className="smallScreen" onClick={close} aria-label="关闭节点库">
          <X size={16} />
        </button>
      </div>
      <div className="nodeSearch">
        <Search size={16} />
        <input
          aria-label="搜索节点"
          placeholder="搜索节点"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {count >= 100 && <p>已达 100 个节点上限</p>}
      {!list.length && <p>没有匹配的节点</p>}
      {groups.map((group) => {
        const keys = list.filter((k) => registry[k].group === group)
        return (
          keys.length > 0 && (
            <section key={group}>
              <h3>{group}</h3>
              {keys.map((k) => (
                <button
                  key={k}
                  disabled={readOnly || count >= 100}
                  draggable={!readOnly && count < 100}
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/flowpilot', k)
                    e.dataTransfer.effectAllowed = 'copy'
                  }}
                  onClick={() => add(k)}
                >
                  <Glyph type={k} />
                  {registry[k].label}
                  <Plus className="plus" size={14} />
                </button>
              ))}
            </section>
          )
        )
      })}
    </aside>
  )
}

function Config({
  node: n,
  patch,
  vars,
}: {
  node: WorkflowNode
  patch: (data: Record<string, unknown>) => void
  vars: Variables
}) {
  function choice(label: string, key: string, value: string, options: Record<string, string>) {
    return (
      <label>
        {label}
        <select value={value} onChange={(e) => patch({ [key]: e.target.value })}>
          {Object.entries(options).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
    )
  }
  function numeric(label: string, key: string, value: number, money = false) {
    return (
      <label>
        {label}
        <NumberField
          label={label}
          value={value}
          money={money}
          change={(v) => patch({ [key]: v })}
        />
      </label>
    )
  }
  function content(key: 'message' | 'prompt', text: string) {
    return (
      <>
        <label>
          {fieldLabel[key]}
          <textarea rows={4} value={text} onChange={(e) => patch({ [key]: e.target.value })} />
        </label>
        <select
          aria-label="插入上游变量"
          value=""
          onChange={(e) => patch({ [key]: text + '{{' + e.target.value + '}}' })}
        >
          <option value="" disabled>
            {vars.size ? '+ 插入上游变量' : '连接上游后可插入变量'}
          </option>
          {[...vars].map(([field, out]) => (
            <option key={field} value={field}>
              {out.label} · {field}
            </option>
          ))}
        </select>
      </>
    )
  }
  switch (n.type) {
    case 'condition':
      return (
        <>
          {!vars.size && <p>连接上游数据后选择条件变量。</p>}
          <Rules group={n.config.when} vars={vars} change={(when) => patch({ when })} />
        </>
      )
    case 'delay':
      return (
        <div className="pair">
          {numeric('等待时长', 'duration', n.config.duration)}
          {choice('单位', 'unit', n.config.unit, units)}
        </div>
      )
    case 'until': {
      const date = new Date(n.config.at)
      const value = Number.isFinite(date.getTime())
        ? new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 16)
        : ''
      return (
        <label>
          指定时间（上海时间）
          <input
            type="datetime-local"
            value={value}
            onChange={(e) => patch({ at: e.target.value ? e.target.value + ':00+08:00' : '' })}
          />
        </label>
      )
    }
    case 'orders':
      return choice('统计范围', 'period', n.config.period, periods)
    case 'coupon':
      return (
        <>
          <label>
            优惠券模板
            <input
              value={n.config.template}
              onChange={(e) => patch({ template: e.target.value })}
            />
          </label>
          {numeric('券面额（元）', 'amountFen', n.config.amountFen, true)}
          {choice('限领规则', 'limit', n.config.limit, limits)}
        </>
      )
    case 'points':
      return numeric('积分数量', 'points', n.config.points)
    case 'sms':
      return content('message', n.config.message)
    case 'copy':
      return (
        <>
          {content('prompt', n.config.prompt)}
          {numeric('文案字数上限', 'maxLength', n.config.maxLength)}
        </>
      )
    case 'classify':
      return (
        <>
          {content('prompt', n.config.prompt)}
          <label>
            分类选项（每行一项，2 至 10 项）
            <textarea
              rows={4}
              value={n.config.categories.join('\n')}
              onChange={(e) => patch({ categories: e.target.value.split('\n') })}
            />
          </label>
        </>
      )
    case 'end':
      return (
        <label>
          结束原因
          <input value={n.config.reason} onChange={(e) => patch({ reason: e.target.value })} />
        </label>
      )
    default:
      return <p>{describe(n)}。此节点无需额外配置。</p>
  }
}

export function Inspector({
  store,
  doc,
  node,
  issues,
  showIssues,
  focus,
  onDelete,
  close,
  brief,
}: {
  store: EditorStore
  doc: WorkflowDocument
  node?: WorkflowNode
  issues: Problem[]
  showIssues: boolean
  focus: (id: string) => void
  onDelete: () => void
  close: () => void
  brief: string
}) {
  const graph = doc.definition
  const { edit } = store.getState()
  const group = useRef<symbol | undefined>(undefined)
  const patch = (fields: Record<string, unknown>) =>
    edit((d) => {
      const n = d.definition.nodes.find((x) => x.id === node?.id)
      if (n) Object.assign(n.config, fields)
    }, group.current)
  const meta = node && registry[node.type]
  return (
    <aside
      className="inspector"
      onFocus={(e) => {
        group.current = e.target.matches('input,textarea') ? Symbol() : undefined
      }}
      onBlur={() => {
        group.current = undefined
      }}
    >
      <div className="panelTitle">
        <h2>{showIssues ? '校验报告' : node ? '节点属性' : '流程概览'}</h2>
        {node && !showIssues && (
          <button className="delete" aria-label="删除节点" title="删除节点" onClick={onDelete}>
            <Trash2 size={16} />
          </button>
        )}
        <button className="smallScreen" onClick={close} aria-label="关闭属性">
          <X size={16} />
        </button>
      </div>
      {showIssues ? (
        <div className="report">
          <strong>{issues.length ? '发现 ' + issues.length + ' 个问题' : '校验通过'}</strong>
          {issues.length === 0 && <p>流程结构完整，变量和配置有效。</p>}
          {issues.map((i, index) => (
            <button key={index} onClick={() => i.nodeId && focus(i.nodeId)}>
              <CircleAlert size={15} />
              <span>
                {i.nodeId} · {fieldLabel[i.field] ?? i.field}
                <br />
                {i.message}
              </span>
            </button>
          ))}
        </div>
      ) : node && meta ? (
        <div key={node.id}>
          <div className="identity">
            <Glyph type={node.type} />
            <div>
              <strong>{meta.label}</strong>
              <small>{node.id}</small>
            </div>
          </div>
          <Config node={node} patch={patch} vars={upstream(graph, node.id)} />
          {issues
            .filter((i) => i.nodeId === node.id)
            .map((i, k) => (
              <p className="problem" key={k}>
                {i.message}
              </p>
            ))}
          {meta.ports.length > 0 && (
            <section>
              <h3>下游节点</h3>
              {meta.ports.map((port) => (
                <label key={port}>
                  {portLabel[port]}
                  <select
                    value={
                      graph.edges.find((e) => e.source === node.id && e.sourcePort === port)
                        ?.target ?? ''
                    }
                    onChange={(e) => edit(connect(node.id, port, e.target.value))}
                  >
                    <option value="">未连接</option>
                    {graph.nodes
                      .filter((n) => n.id !== node.id && registry[n.type].group !== '触发')
                      .map((n) => (
                        <option key={n.id} value={n.id}>
                          {registry[n.type].label} · {n.id}
                        </option>
                      ))}
                  </select>
                </label>
              ))}
            </section>
          )}
          {Object.keys(meta.outputs).length > 0 && (
            <section>
              <h3>输出变量</h3>
              {Object.entries(meta.outputs).map(([k, out]) => (
                <p className="outputVar" key={k}>
                  {out.label}
                  <code>
                    {node.id}.{k}
                  </code>
                </p>
              ))}
            </section>
          )}
        </div>
      ) : (
        <>
          <div className="counts">
            <b>{graph.nodes.length} 个节点</b>
            <b>{graph.edges.length} 条连线</b>
          </div>
          <h3>活动规则</h3>
          <p>{brief || '暂未填写规则。可返回工作台编辑草稿说明。'}</p>
          <section>
            <h3>如何搭建</h3>
            <p>
              从触发节点开始。选中节点后点击节点库，按可用出口顺序自动连接。拖动端口或在属性里选择下游，也可以手动连线。
            </p>
          </section>
        </>
      )}
    </aside>
  )
}
