import { useEffect, useRef } from 'react'
import {
  registry,
  type WorkflowNode,
  type WorkflowDocument,
  type SimulationStep,
} from '@flowpilot/contracts'
export function summary(n: WorkflowNode) {
  switch (n.type) {
    case 'condition':
      return n.config.when.rules
        .map((r) => {
          if (!('field' in r)) return ''
          const field = r.field.split('.')[1]
          const op = { gte: '≥', lte: '≤', gt: '>', lt: '<', eq: '=', ne: '≠' }[r.operator]
          if (field === 'isMember') return '会员'
          if (field === 'hasPaid') return '已支付'
          if (field === 'paidAmountFen') return op + ' ¥' + Number(r.value) / 100
          return (
            (field === 'level' ? '等级' : '未登录') +
            op +
            r.value +
            (field === 'level' ? '' : '天')
          )
        })
        .join(' 且 ')
    case 'coupon':
      return (
        '¥' +
        n.config.amountFen / 100 +
        ' · ' +
        { campaign: '活动限一次', day: '每日一次', order: '每单一次' }[n.config.limit]
      )
    case 'end':
      return n.config.reason
    case 'points':
      return '+' + n.config.points + ' 积分'
    case 'delay':
      return (
        n.config.duration +
        { days: ' 天', hours: ' 小时', minutes: ' 分钟', seconds: ' 秒' }[n.config.unit]
      )
    case 'copy':
    case 'classify':
      return '预置模拟'
    case 'sms':
      return '模拟发送'
    default:
      return registry[n.type].group
  }
}
export function Graph({
  doc,
  steps,
  current,
  pick,
}: {
  doc: WorkflowDocument
  steps: SimulationStep[]
  current?: string
  pick: (id: string) => void
}) {
  const parent = useRef<HTMLDivElement>(null)
  const { nodes, edges } = doc.definition
  const nodeWidth = 118
  const min = Math.min(...Object.values(doc.layout).map((p) => p.x))
  const coords = nodes.map((n) => ({
    id: n.id,
    x: Math.round(doc.layout[n.id]!.y * 1.23) + 15,
    y: Math.round((doc.layout[n.id]!.x - min) * 0.44) + 18,
  }))
  const pos = (id: string) => coords.find((p) => p.id === id)!
  const width = Math.max(...coords.map((p) => p.x)) + nodeWidth + 15
  const height = Math.max(...coords.map((p) => p.y)) + 80
  useEffect(() => {
    const el = parent.current
    const selected = el?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (el && selected)
      el.scrollLeft = selected.offsetLeft - (el.clientWidth - selected.offsetWidth) / 2
  }, [current])
  return (
    <div className="scGraph" ref={parent} aria-label="流程快照">
      <div style={{ width, height, position: 'relative' }}>
        <svg width={width} height={height} aria-hidden="true">
          {edges.map((edge) => {
            const from = pos(edge.source),
              to = pos(edge.target)
            const active = steps.some((t) => t.nodeId === from.id && t.port === edge.sourcePort)
            const x = from.x + nodeWidth,
              y = from.y + 29,
              x2 = to.x,
              y2 = to.y + 29
            return (
              <g key={edge.source + edge.sourcePort}>
                <path
                  d={`M${x},${y} C${x + 20},${y} ${x2 - 20},${y2} ${x2},${y2}`}
                  fill="none"
                  strokeWidth={active ? 2.5 : 1.5}
                  stroke={active ? '#6956ee' : '#c4cada'}
                />
                {edge.sourcePort !== 'next' && (
                  <text
                    x={x2 - 16}
                    y={y2 - 7}
                    fontSize="10"
                    fill={active ? '#5641d0' : '#6a7287'}
                  >
                    {edge.sourcePort === 'yes' ? '是' : '否'}
                  </text>
                )}
              </g>
            )
          })}
        </svg>
        {nodes.map((n) => (
          <button
            key={n.id}
            className="scNode"
            style={{ top: pos(n.id).y, left: pos(n.id).x, width: nodeWidth }}
            data-path={steps.some((t) => t.nodeId === n.id)}
            aria-pressed={current === n.id}
            onClick={() => pick(n.id)}
          >
            <strong>{registry[n.type].label}</strong>
            <small>{summary(n)}</small>
          </button>
        ))}
      </div>
    </div>
  )
}
