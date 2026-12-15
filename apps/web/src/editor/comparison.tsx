import { useQuery } from '@tanstack/react-query'
import { registry, detailSchema, type DraftDetail } from '@flowpilot/contracts'
import { api } from '../api'
import { fieldLabel, portLabel } from './model'
import './transfer.css'
type Version = Pick<DraftDetail, 'title' | 'brief' | 'document'>
function entries({ title, brief, document: { definition, layout, viewport } }: Version) {
  const fields = new Map<string, string>()
  fields.set('活动名称', title)
  fields.set('活动规则', brief)
  for (const node of definition.nodes) {
    fields.set(node.id + ' · 节点', registry[node.type].label)
    for (const [k, v] of Object.entries(node.config)) {
      fields.set(
        node.id + ' · ' + (fieldLabel[k] ?? k),
        k === 'amountFen'
          ? '¥' + Number(v) / 100
          : typeof v === 'object'
            ? JSON.stringify(v)
            : String(v),
      )
    }
    const p = layout[node.id]!
    fields.set(node.id + ' · 位置', p.x + ', ' + p.y)
  }
  for (const e of definition.edges)
    fields.set(e.source + ' · ' + portLabel[e.sourcePort] + ' →', e.target)
  if (viewport) fields.set('视口', JSON.stringify(viewport))
  return fields
}
export function Difference({
  before,
  after,
  labels,
}: {
  before: Version
  after: Version
  labels: [string, string]
}) {
  const left = entries(before),
    right = entries(after)
  const rows = [...new Set([...left.keys(), ...right.keys()])].filter(
    (k) => left.get(k) !== right.get(k),
  )
  return rows.length ? (
    <div className="differences">
      <table>
        <thead>
          <tr>
            <th>变更项</th>
            <th>{labels[0]}</th>
            <th>{labels[1]}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((k) => (
            <tr key={k}>
              <th>{k}</th>
              <td>{left.get(k) ?? '—'}</td>
              <td>{right.get(k) ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <p>两份内容相同。</p>
  )
}

export function RemoteComparison({ id, local }: { id: string; local: Version }) {
  const remote = useQuery({
    queryKey: ['conflict', id],
    queryFn: async () => detailSchema.parse(await api('/workflows/' + id)),
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  if (remote.isPending) return <p>正在读取最新修订…</p>
  if (remote.isError)
    return (
      <button type="button" onClick={() => void remote.refetch()}>
        差异读取失败，点击重试
      </button>
    )
  return (
    <Difference
      before={remote.data}
      after={local}
      labels={['最新修订 ' + remote.data.revision, '本地修改']}
    />
  )
}
