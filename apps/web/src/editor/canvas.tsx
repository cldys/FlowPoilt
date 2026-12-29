import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  useReactFlow,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import { CircleAlert, Eye, MousePointerClick, X } from 'lucide-react'
import {
  nodeTypes,
  registry,
  type NodeType,
  type Proposal,
  type WorkflowDocument,
  type WorkflowEdge,
  type WorkflowNode,
  type Port,
  type Problem,
  type SimulationStep,
} from '@flowpilot/contracts'
import { useStore } from 'zustand'
import { Glyph, colors } from './panels'
import { conditionText } from './condition-text'
import { connect, describe, portLabel, type Point, type EditorStore } from './model'

export type DraftProposal = Proposal & { sourceDoc: WorkflowDocument }
export type PreviewTarget = { patch: DraftProposal; original?: boolean; focus?: string }

export type Card = Node<
  { node: WorkflowNode; issue?: string; text: string; change?: string },
  NodeType
>
function NodeCard({ data: { node, issue, text, change } }: NodeProps<Card>) {
  const meta = registry[node.type]
  return (
    <div
      className={'nodeCard' + (issue ? ' warning' : '')}
      title={issue ? issue + ' · ' + text : text}
      data-change={change}
    >
      {meta.group !== '触发' && <Handle type="target" position={Position.Top} />}
      <Glyph type={node.type} />
      <div className={node.type === 'condition' ? 'conditionText' : undefined}>
        <strong>{meta.label}</strong>
        <small>{text}</small>
      </div>
      {change && <span className="nodeChange">{change}</span>}
      {issue && <CircleAlert className="flag" size={15} />}
      {meta.ports.map((p) => (
        <Handle
          key={p}
          id={p}
          type="source"
          position={Position.Bottom}
          className={p}
          style={{ left: p === 'yes' ? '25%' : p === 'no' ? '75%' : '50%' }}
        >
          {p !== 'next' && <span>{portLabel[p]}</span>}
        </Handle>
      ))}
    </div>
  )
}
// React Flow remeasures the ports when an import or undo changes a node's type.
export const cards = Object.fromEntries(nodeTypes.map((type) => [type, NodeCard]))
const cardSize = { width: 210, height: 70 }
export const fitOptions = { padding: 0.16, maxZoom: 1.1 }
export function canvasCard(
  doc: WorkflowDocument,
  node: WorkflowNode,
  options: { change?: string; issue?: string; position?: Point } = {},
): Card {
  const text = node.type === 'condition' ? conditionText(node, doc.definition) : describe(node)
  return {
    id: node.id,
    type: node.type,
    ...cardSize,
    // Fixed-size cards keep their measured ports across selection and trail updates.
    measured: cardSize,
    position: options.position ?? doc.layout[node.id]!,
    data: { node, text, change: options.change, issue: options.issue },
    ariaLabel: [registry[node.type].label, text, options.change].filter(Boolean).join(' · '),
  }
}

export function canvasEdge(e: WorkflowEdge, routes?: Map<string, string>) {
  const id = e.source + '.' + e.sourcePort
  const highlighted = routes?.get(id) === e.target
  const color = highlighted
    ? '#5848ed'
    : { yes: '#0eae8c', no: '#e88c49', next: '#99a4c3' }[e.sourcePort]
  return {
    id,
    source: e.source,
    target: e.target,
    sourceHandle: e.sourcePort,
    style: { stroke: color, strokeWidth: highlighted ? 3.5 : 1.8 },
    markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
  }
}

export function Canvas({
  store,
  issues,
  select,
  add,
  trail: simulation,
  preview,
  showPreview,
}: {
  store: EditorStore
  issues: Problem[]
  select: (id?: string) => void
  add: (type: NodeType, at?: Point) => void
  trail?: SimulationStep[]
  preview?: PreviewTarget
  showPreview: (target?: PreviewTarget) => void
}) {
  const { doc: draft, edit, selected } = useStore(store)
  const flow = useReactFlow()
  const board = useRef<HTMLDivElement>(null)
  const patch = preview?.patch
  const trail = preview ? undefined : simulation
  const doc = patch && !preview?.original ? patch.after : draft
  const comparing = !!patch?.before.definition.nodes.length
  const framePreview = useEffectEvent(() => {
    const pos = preview?.focus && doc.layout[preview.focus]
    if (pos) void flow.setCenter(pos.x + 105, pos.y + 35, { zoom: 1 })
    else void flow.fitView(fitOptions)
  })
  // Preview has its own framing. Never persist it as the editor's viewport.
  useLayoutEffect(() => {
    if (!patch) return
    const previous = flow.getViewport()
    const resize = new ResizeObserver(() => framePreview())
    resize.observe(board.current!)
    return () => {
      resize.disconnect()
      void flow.setViewport(previous)
    }
  }, [patch, flow])
  useLayoutEffect(() => {
    if (preview?.focus) framePreview()
  }, [preview])
  const [drag, setDrag] = useState<{ id: string; position: Point }>()
  const visited = useMemo(() => {
    const current = new Map(doc.definition.nodes.map((n) => [n.id, n.type]))
    const ids = new Set<string>()
    const routes = new Map<string, string>()
    trail?.forEach((step, i) => {
      if (current.get(step.nodeId) !== step.type) return
      ids.add(step.nodeId)
      const next = trail[i + 1]
      if (next && current.get(next.nodeId) === next.type && step.port)
        routes.set(step.nodeId + '.' + step.port, next.nodeId)
    })
    return { ids, routes }
  }, [doc.definition.nodes, trail])
  const nodes = useMemo<Card[]>(() => {
    const changed = new Set(patch?.changes.map((item) => item.nodeId))
    return doc.definition.nodes.map((node) => {
      const change =
        !patch || preview?.original
          ? undefined
          : !patch.before.layout[node.id]
            ? '新增'
            : changed.has(node.id)
              ? '已修改'
              : undefined
      return {
        ...canvasCard(doc, node, {
          change,
          issue: patch ? undefined : issues.find((i) => i.nodeId === node.id)?.message,
          position: !patch && drag?.id === node.id ? drag.position : undefined,
        }),
        selected: node.id === (preview ? preview.focus : selected),
        className: visited.ids.has(node.id) ? 'inTrail' : undefined,
      }
    })
  }, [doc, drag, issues, selected, visited, patch, preview])
  const edges = useMemo(
    () => doc.definition.edges.map((e) => canvasEdge(e, visited.routes)),
    [doc.definition.edges, visited],
  )
  return (
    <div
      ref={board}
      className="board"
      onDragOver={(e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={(e) => {
        e.preventDefault()
        if (preview) return
        const type = e.dataTransfer.getData('application/flowpilot') as NodeType
        if (nodeTypes.includes(type)) {
          const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
          add(type, { x: p.x - 105, y: p.y - 35 })
        }
      }}
    >
      {preview && (
        <div className="previewBar" role="group" aria-label="提案预览">
          <strong>
            <Eye size={16} />
            只读预览{simulation && ' · 活动预演使用原稿'}
          </strong>
          {comparing && (
            <div>
              <button
                aria-pressed={!!preview.original}
                onClick={() => showPreview({ patch: preview.patch, original: true })}
              >
                当前流程
              </button>
              <button
                aria-pressed={!preview.original}
                onClick={() => showPreview({ patch: preview.patch })}
              >
                应用后效果
              </button>
            </div>
          )}
          <button onClick={() => showPreview()} title="退出预览 (Esc)">
            <X size={14} />
            退出预览
          </button>
        </div>
      )}
      <ReactFlow<Card>
        nodes={nodes}
        edges={edges}
        nodeTypes={cards}
        minZoom={0.1}
        maxZoom={2}
        fitView={!doc.viewport && nodes.length > 0}
        fitViewOptions={fitOptions}
        defaultViewport={doc.viewport}
        multiSelectionKeyCode={null}
        deleteKeyCode={null}
        selectionKeyCode={null}
        nodesDraggable={!preview}
        nodesConnectable={!preview}
        elementsSelectable={!preview}
        // Keep pointer events for the full configuration tooltip in read-only mode.
        onNodeClick={(_, n) => {
          if (!preview) select(n.id)
        }}
        onPaneClick={preview ? undefined : () => select()}
        onNodeDragStart={preview ? undefined : (_, n) => select(n.id)}
        onNodeDrag={(_, n) => setDrag({ id: n.id, position: n.position })}
        onNodeDragStop={(_, n) => {
          setDrag(undefined)
          if (preview) return
          edit((d) => {
            d.layout[n.id] = n.position
          })
        }}
        onConnect={(c) => {
          if (!preview && c.sourceHandle && c.source !== c.target)
            edit(connect(c.source, c.sourceHandle as Port, c.target))
        }}
        onEdgeDoubleClick={(_, e) => {
          if (!preview) edit(connect(e.source, e.sourceHandle as Port, ''))
        }}
      >
        <Background color="#cfd4e4" gap={19} size={1.1} />
        <Controls showInteractive={false} fitViewOptions={fitOptions} />
        {nodes.length > 0 && (
          <MiniMap<Card>
            style={{ width: 132, height: 88 }}
            zoomable
            pannable
            nodeBorderRadius={8}
            nodeColor={(n) => colors[registry[n.data.node.type].group]}
            maskColor="#eceefd99"
          />
        )}
      </ReactFlow>
      {!nodes.length && (
        <div className="boardHelp">
          <MousePointerClick size={28} />
          <b>从一个触发节点开始</b>
          <p>点击或拖入节点，搭建你的营销流程</p>
        </div>
      )}
    </div>
  )
}
