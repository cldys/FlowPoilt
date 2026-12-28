import { createStore } from 'zustand'
import {
  createNode,
  registry,
  validateGraph,
  workflowDocument,
  type Port,
  type DraftDetail,
  type NodeType,
  type WorkflowDocument,
  type WorkflowNode,
  type Problem,
} from '@flowpilot/contracts'

export type Point = { x: number; y: number }
export type Edit = (doc: WorkflowDocument) => void
type Snapshot = { doc: WorkflowDocument; selected?: string }
const snapshot = ({ doc, selected }: Snapshot) => ({ doc, selected })
export function storeFor(original: DraftDetail) {
  return createStore<{
    saved: DraftDetail
    doc: WorkflowDocument
    selected?: string
    select: (id?: string) => void
    past: Snapshot[]
    future: Snapshot[]
    group?: symbol
    undo: () => void
    redo: () => void
    edit: (command: Edit, group?: symbol) => void
    savedAs: (saved: DraftDetail, source: WorkflowDocument) => void
  }>((set) => ({
    saved: original,
    past: [],
    future: [],
    doc: original.document,
    selected: original.document.definition.nodes.find((n) => n.type === 'condition')?.id,
    select: (selected) => set({ selected }),
    undo: () =>
      set((s) => {
        const previous = s.past.at(-1)
        return previous
          ? {
              ...previous,
              past: s.past.slice(0, -1),
              future: [snapshot(s), ...s.future],
              group: undefined,
            }
          : s
      }),
    redo: () =>
      set((s) => {
        const next = s.future[0]
        return next
          ? {
              ...next,
              past: [...s.past, snapshot(s)],
              future: s.future.slice(1),
              group: undefined,
            }
          : s
      }),
    edit: (command, group) =>
      set((state) => {
        const doc = structuredClone(state.doc)
        command(doc)
        if (JSON.stringify(doc) === JSON.stringify(state.doc)) return state
        const merge = group !== undefined && group === state.group
        return {
          doc,
          group,
          past: merge ? state.past : [...state.past.slice(-49), snapshot(state)],
          future: [],
        }
      }),
    savedAs: (saved, source) =>
      set((state) => ({
        saved,
        group: undefined,
        doc: state.doc === source ? saved.document : state.doc,
      })),
  }))
}
export type EditorStore = ReturnType<typeof storeFor>
export const portLabel = { next: '下一步', yes: '是', no: '否' }
export const units = { seconds: '秒', minutes: '分钟', hours: '小时', days: '天' }
export const limits = {
  campaign: '活动期间每人一次',
  day: '每天每人一次',
  order: '每笔订单一次',
}
export const periods = {
  sinceRegistration: '自注册以来',
  last30days: '最近 30 天',
  last90days: '最近 90 天',
  all: '全部订单',
}
export const opLabel = { eq: '等于', ne: '不等于', gt: '>', gte: '≥', lt: '<', lte: '≤' }
export const fieldLabel: Record<string, string> = {
  duration: '等待时长',
  at: '指定时间',
  message: '短信内容',
  points: '积分数量',
  template: '优惠券模板',
  amountFen: '券面额',
  prompt: '提示词',
  categories: '分类选项',
  reason: '结束原因',
  value: '判断值',
  operator: '运算符',
  maxLength: '文案字数',
  when: '判断条件',
}
export function problems(doc: WorkflowDocument): { invalid: Problem[]; issues: Problem[] } {
  const result = workflowDocument.safeParse(doc)
  const invalid: Problem[] = result.success
    ? []
    : result.error.issues.map((issue) => {
        const path = issue.path
        const id =
          path[1] === 'nodes' && typeof path[2] === 'number'
            ? doc.definition.nodes[path[2]]?.id
            : undefined
        const key = String(path.at(-1))
        const label = fieldLabel[key] ?? fieldLabel[String(path[4])] ?? '配置'
        return { nodeId: id, field: path.slice(4).join('.'), message: label + '不符合要求' }
      })
  return { invalid, issues: [...invalid, ...validateGraph(doc.definition)] }
}

export function connect(source: string, sourcePort: Port, target: string): Edit {
  return ({ definition: g }) => {
    g.edges = g.edges.filter((e) => e.source !== source || e.sourcePort !== sourcePort)
    if (target) g.edges.push({ source, sourcePort, target })
  }
}
export function remove(id: string): Edit {
  return ({ definition: g, layout }) => {
    g.nodes = g.nodes.filter((n) => n.id !== id)
    g.edges = g.edges.filter((e) => e.source !== id && e.target !== id)
    delete layout[id]
  }
}
export function newNode(
  doc: WorkflowDocument,
  type: NodeType,
  parentId?: string,
  port?: Port,
  at?: Point,
) {
  const { nodes } = doc.definition
  let id: string = type
  for (let i = 2; nodes.some((n) => n.id === id); i++) id = type + i
  const node = createNode(type, id)
  const pos = parentId && doc.layout[parentId]
  const point =
    at ??
    (pos && port
      ? { x: pos.x + (port === 'yes' ? -136 : port === 'no' ? 136 : 0), y: pos.y + 134 }
      : { x: 0, y: 0 })
  if (!at)
    while (
      Object.values(doc.layout).some(
        (p) => Math.abs(p.x - point.x) < 215 && Math.abs(p.y - point.y) < 80,
      )
    )
      point.x += 242
  return { node, point }
}
export function append(store: EditorStore, type: NodeType, at?: Point) {
  const { doc, selected, select, edit } = store.getState()
  const { nodes, edges } = doc.definition
  if (nodes.length >= 100) return
  const parent = nodes.find((n) => n.id === selected)
  const port =
    parent && registry[type].group !== '触发'
      ? registry[parent.type].ports.find(
          (p) => !edges.some((e) => e.source === parent.id && e.sourcePort === p),
        )
      : undefined
  const { node, point } = newNode(doc, type, parent?.id, port, at)
  const { id } = node
  edit((d) => {
    d.definition.nodes.push(node)
    d.layout[id] = point
    if (parent && port) connect(parent.id, port, id)(d)
  })
  select(id)
}
export function describe(n: WorkflowNode) {
  switch (n.type) {
    case 'register':
      return '新用户完成注册'
    case 'manual':
      return '指定用户 · 手动启动'
    case 'paid':
      return '订单支付成功时'
    case 'condition':
      return (
        n.config.when.rules.length +
        ' 项条件 · ' +
        (n.config.when.logic === 'and' ? '全部满足' : '任意满足')
      )
    case 'coupon':
      return '¥' + n.config.amountFen / 100 + ' · ' + limits[n.config.limit]
    case 'delay':
      return '等待 ' + n.config.duration + ' ' + units[n.config.unit]
    case 'until':
      return new Date(n.config.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
    case 'orders':
      return periods[n.config.period] + ' · 已支付'
    case 'points':
      return '增加 ' + n.config.points + ' 积分'
    case 'user':
      return '会员信息与累计消费'
    case 'end':
      return n.config.reason
    case 'sms':
      return n.config.message
    case 'copy':
      return n.config.prompt
    case 'classify':
      return n.config.categories.join(' / ')
  }
}
