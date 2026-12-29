import { useLayoutEffect, useMemo, useState } from 'react'
import { Background, Controls, ReactFlow, useReactFlow, useStore } from '@xyflow/react'
import { X } from 'lucide-react'
import { registry, type WorkflowDocument } from '@flowpilot/contracts'
import { canvasCard, canvasEdge, cards, fitOptions, type Card } from './editor/canvas'
import { Glyph } from './editor/panels'
import '@xyflow/react/dist/style.css'
import './editor/editor.css'
import './approval-flow.css'

function FlowControls() {
  const { fitView } = useReactFlow()
  const width = useStore((state) => state.width)
  const height = useStore((state) => state.height)
  // Reframe when the dialog or detail column changes size, never on pan or zoom.
  useLayoutEffect(() => {
    if (width && height) void fitView(fitOptions)
  }, [width, height, fitView])
  return <Controls showInteractive={false} fitViewOptions={fitOptions} />
}

const directions = { next: '下一步', yes: '满足时', no: '不满足时' }

export function ApprovalFlow({ document }: { document: WorkflowDocument }) {
  const [selected, select] = useState<string>()
  const nodes = useMemo<Card[]>(
    () =>
      document.definition.nodes.map((node) => ({
        ...canvasCard(document, node),
        ariaRole: 'button',
        domAttributes: { 'aria-pressed': selected === node.id },
        selected: selected === node.id,
      })),
    [document, selected],
  )
  const edges = useMemo(
    () => document.definition.edges.map((edge) => ({ ...canvasEdge(edge), selectable: false })),
    [document.definition.edges],
  )
  const detail = nodes.find((card) => card.selected)?.data
  const node = detail?.node
  return (
    <div className="approvalFlow">
      <div className="approvalMap">
        <ReactFlow<Card>
          aria-label="只读送审流程图"
          ariaLabelConfig={{
            'node.a11yDescription.default': '按回车键或空格键查看节点详情',
            'controls.ariaLabel': '流程图缩放',
            'controls.zoomIn.ariaLabel': '放大',
            'controls.zoomOut.ariaLabel': '缩小',
            'controls.fitView.ariaLabel': '适应窗口',
          }}
          nodeTypes={cards}
          nodes={nodes}
          edges={edges}
          fitView
          fitViewOptions={fitOptions}
          minZoom={0.01}
          maxZoom={2}
          nodesDraggable={false}
          nodesConnectable={false}
          edgesReconnectable={false}
          edgesFocusable={false}
          deleteKeyCode={null}
          multiSelectionKeyCode={null}
          selectionKeyCode={null}
          onNodesChange={(changes) => {
            const selection = changes.filter((change) => change.type === 'select')
            if (selection.length) select(selection.find((change) => change.selected)?.id)
          }}
        >
          <Background color="#cfd4e4" gap={19} size={1} />
          <FlowControls />
        </ReactFlow>
      </div>
      {node && detail && (
        <aside key={node.id} aria-label="节点详情" aria-live="polite" className="approvalNode">
          <div>
            <Glyph type={node.type} />
            <strong>{registry[node.type].label}</strong>
            <button type="button" aria-label="关闭节点详情" onClick={() => select(undefined)}>
              <X size={17} />
            </button>
          </div>
          <p>
            {detail.text}
            {node.type === 'until' && '（北京时间）'}
          </p>
          {node.type === 'coupon' && <p>券模板 · {node.config.template}</p>}
          {node.type === 'copy' && <p>最多 {node.config.maxLength} 字</p>}
          {node.type === 'classify' && <p>提示词 · {node.config.prompt}</p>}
          {registry[node.type].ports.map((port) => {
            const edge = edges.find((e) => e.source === node.id && e.sourceHandle === port)
            const target = nodes.find((card) => card.id === edge?.target)
            return (
              <div key={port} className="approvalRoute">
                <b>{directions[port]}</b>
                <span>{target?.ariaLabel}</span>
              </div>
            )
          })}
        </aside>
      )}
    </div>
  )
}
