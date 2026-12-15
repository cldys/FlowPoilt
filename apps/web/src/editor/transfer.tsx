import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Download, Upload, Blocks, X } from 'lucide-react'
import {
  template,
  templateNames,
  registry,
  workflowDocument,
  type TemplateName,
  type WorkflowDocument,
  type DraftDetail,
} from '@flowpilot/contracts'
import { useReactFlow } from '@xyflow/react'
import { useStore } from 'zustand'
import { fitOptions } from './canvas'
import { fieldLabel, portLabel, type EditorStore } from './model'
import './transfer.css'

export function Dialog({
  title,
  children,
  close,
}: {
  title: string
  children: ReactNode
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog ref={ref} className="compare" aria-label={title} onCancel={close}>
      <header>
        <h2>{title}</h2>
        <button aria-label="关闭" onClick={close}>
          <X size={17} />
        </button>
      </header>
      {children}
    </dialog>
  )
}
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
function download(doc: WorkflowDocument) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = 'flowpilot-v1.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function Transfer({
  store,
  invalid,
  notify,
  applied,
}: {
  store: EditorStore
  invalid: boolean
  notify: (msg: string) => void
  applied: () => void
}) {
  const { doc, saved, edit } = useStore(store)
  const file = useRef<HTMLInputElement>(null)
  const [choose, setChoose] = useState(false)
  const [preview, setPreview] = useState<{ name: string; document: WorkflowDocument }>()
  const flow = useReactFlow()
  async function read(input: File) {
    try {
      if (input.size > 2 * 1024 * 1024) throw Error()
      const result = workflowDocument.safeParse(JSON.parse(await input.text()))
      if (!result.success) throw Error()
      setPreview({ name: input.name, document: result.data })
    } catch {
      notify('导入失败，请检查文件大小、协议版本和节点配置。原画布已保留。')
    }
  }
  function close() {
    setChoose(false)
    setPreview(undefined)
  }
  function apply(document: WorkflowDocument) {
    edit((d) => {
      d.definition = document.definition
      d.layout = document.layout
      d.viewport = document.viewport
    })
    close()
    applied()
    requestAnimationFrame(() => void flow.fitView(fitOptions))
  }
  return (
    <>
      <button aria-label="使用模板" title="使用模板" onClick={() => setChoose(true)}>
        <Blocks size={16} />
        <span>模板</span>
      </button>
      <input
        type="file"
        aria-label="选择流程文件"
        hidden
        ref={file}
        accept=".json,application/json"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void read(f)
        }}
      />
      <button aria-label="导入" title="导入 JSON" onClick={() => file.current?.click()}>
        <Upload size={16} />
        <span>导入</span>
      </button>
      <button
        aria-label="导出"
        title="导出 JSON"
        onClick={() =>
          invalid
            ? notify('请先修正配置错误，再导出流程')
            : download({ ...doc, viewport: flow.getViewport() })
        }
      >
        <Download size={16} />
        <span>导出</span>
      </button>
      {choose && !preview && (
        <Dialog title="选择流程模板" close={close}>
          <p>选择后可预览节点、配置和连线的变化。</p>
          <div className="templateList">
            {(Object.keys(templateNames) as TemplateName[]).map((k) => (
              <button
                key={k}
                onClick={() => setPreview({ name: templateNames[k], document: template(k) })}
              >
                {templateNames[k]}
              </button>
            ))}
          </div>
        </Dialog>
      )}
      {preview && (
        <Dialog title="预览画布变更" close={close}>
          <p>
            {preview.name} · {preview.document.definition.nodes.length} 个节点，
            {preview.document.definition.edges.length} 条连线
          </p>
          <p>应用后替换当前画布，保留草稿名称和活动规则。可一次撤销。</p>
          <Difference
            before={{ ...saved, document: doc }}
            after={{ ...saved, document: preview.document }}
            labels={['当前画布', '应用后']}
          />
          <div className="actions">
            <button className="secondary" onClick={close}>
              取消
            </button>
            <button className="primary" onClick={() => apply(preview.document)}>
              应用到画布
            </button>
          </div>
        </Dialog>
      )}
    </>
  )
}
