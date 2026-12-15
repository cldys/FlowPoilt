import { useMemo, useState } from 'react'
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
import { CircleAlert, MousePointerClick } from 'lucide-react'
import {
  nodeTypes,
  registry,
  type NodeType,
  type WorkflowNode,
  type Port,
  type Problem,
  type SimulationStep,
} from '@flowpilot/contracts'
import { useStore } from 'zustand'
import { Glyph, colors } from './panels'
import { connect, describe, portLabel, type Point, type EditorStore } from './model'

type Card = Node<{ node: WorkflowNode; issue?: string }, 'card'>
function NodeCard({ data: { node, issue } }: NodeProps<Card>) {
  const meta = registry[node.type]
  return (
    <div className={'nodeCard' + (issue ? ' warning' : '')} title={issue ?? describe(node)}>
      {meta.group !== '触发' && <Handle type="target" position={Position.Top} />}
      <Glyph type={node.type} />
      <div>
        <strong>{meta.label}</strong>
        <small>{describe(node)}</small>
      </div>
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
const cards = { card: NodeCard }
export const fitOptions = { padding: 0.16, maxZoom: 1.1 }
export function Canvas({
  store,
  issues,
  select,
  add,
  trail,
}: {
  store: EditorStore
  issues: Problem[]
  select: (id?: string) => void
  add: (type: NodeType, at?: Point) => void
  trail?: SimulationStep[]
}) {
  const { doc, edit, selected } = useStore(store)
  const flow = useReactFlow()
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
  const nodes = useMemo<Card[]>(
    () =>
      doc.definition.nodes.map((node) => ({
        id: node.id,
        type: 'card',
        width: 210,
        height: 70,
        position: drag?.id === node.id ? drag.position : doc.layout[node.id]!,
        data: { node, issue: issues.find((i) => i.nodeId === node.id)?.message },
        selected: node.id === selected,
        className: visited.ids.has(node.id) ? 'inTrail' : undefined,
        ariaLabel: registry[node.type].label + ' ' + node.id,
      })),
    [doc, drag, issues, selected, visited],
  )
  const edges = useMemo(
    () =>
      doc.definition.edges.map((e) => {
        const id = e.source + '.' + e.sourcePort
        const highlighted = visited.routes.get(id) === e.target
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
      }),
    [doc.definition.edges, visited],
  )
  return (
    <div
      className="board"
      onDragOver={(e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={(e) => {
        e.preventDefault()
        const type = e.dataTransfer.getData('application/flowpilot') as NodeType
        if (nodeTypes.includes(type)) {
          const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
          add(type, { x: p.x - 105, y: p.y - 35 })
        }
      }}
    >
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
        onNodeClick={(_, n) => select(n.id)}
        onPaneClick={() => select()}
        onNodeDragStart={(_, n) => select(n.id)}
        onNodeDrag={(_, n) => setDrag({ id: n.id, position: n.position })}
        onNodeDragStop={(_, n) => {
          setDrag(undefined)
          edit((d) => {
            d.layout[n.id] = n.position
          })
        }}
        onConnect={(c) => {
          if (c.sourceHandle && c.source !== c.target)
            edit(connect(c.source, c.sourceHandle as Port, c.target))
        }}
        onEdgeDoubleClick={(_, e) => {
          edit(connect(e.source, e.sourceHandle as Port, ''))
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
