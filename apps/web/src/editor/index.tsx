import { useEffect, useMemo, useState } from 'react'
import { useStore } from 'zustand'
import { ReactFlowProvider, useReactFlow } from '@xyflow/react'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  Save,
  PanelLeft,
  PanelRight,
  Undo2,
  Redo2,
  Network,
  FlaskConical,
  Sparkles,
} from 'lucide-react'
import { arrange } from './layout'
import { Transfer, Dialog } from './transfer'
import { RemoteComparison } from './comparison'
import {
  detailSchema,
  type DraftDetail,
  type NodeType,
  type SimulationStep,
  type WorkflowDocument,
} from '@flowpilot/contracts'
import { api, ApiError, queryClient } from '../api'
import { Canvas, fitOptions, type PreviewTarget } from './canvas'
import { Copilot } from './copilot'
import { SimulationLab } from './simulation'
import { Palette, Inspector } from './panels'
import { append, remove, problems, storeFor, type Point } from './model'
import '@xyflow/react/dist/style.css'
import './editor.css'

export default function Editor({ id, user }: { id: string; user: string }) {
  const detail = useQuery({
    queryKey: ['editor', user, id],
    queryFn: async () => detailSchema.parse(await api('/workflows/' + id)),
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  if (detail.isPending) return <main className="loading">正在打开画布…</main>
  if (detail.isError)
    return (
      <main className="loading">
        <p>无法读取当前流程或协议版本不受支持，原草稿未改动。</p>
        <button className="primary" onClick={() => (location.hash = '')}>
          返回工作台
        </button>
      </main>
    )
  return (
    <ReactFlowProvider>
      <Studio original={detail.data} user={user} />
    </ReactFlowProvider>
  )
}
function Studio({ original, user }: { original: DraftDetail; user: string }) {
  const [store] = useState(() => storeFor(original))
  const { doc, saved, selected, select, edit, undo, redo, past, future } = useStore(store)
  const flow = useReactFlow()
  const [side, setSide] = useState<'palette' | 'inspector' | 'none'>('none')
  const [checkTarget, setCheckTarget] = useState<{ doc: WorkflowDocument }>()
  const [notice, setNotice] = useState('')
  const [assistant, setAssistant] = useState(false)
  const [target, showPreview] = useState<PreviewTarget>()
  const preview =
    assistant && target?.patch.sourceDoc === doc && target.patch.revision === saved.revision
      ? target
      : undefined
  useEffect(() => {
    if (target && !preview) showPreview(undefined)
  }, [target, preview])
  const [riskSource, setRiskSource] = useState<{
    doc: WorkflowDocument
    risks: import('@flowpilot/contracts').FlowFinding[]
  }>()
  const [lab, setLab] = useState(false)
  const [trail, setTrail] = useState<SimulationStep[]>([])
  const { issues, invalid } = useMemo(() => problems(doc), [doc])
  const node = doc.definition.nodes.find((n) => n.id === selected)
  const dirty = doc !== saved.document
  const path = '/workflows/' + saved.id
  const layout = useMutation({
    mutationFn: (source: WorkflowDocument) => arrange(source.definition),
    onSuccess: (positions, source) => {
      if (store.getState().doc !== source) {
        setNotice('画布已修改，请重新布局')
        return
      }
      edit((d) => {
        d.layout = positions
      })
      requestAnimationFrame(() => void flow.fitView(fitOptions))
      setNotice('已自动布局')
    },
    onError: () => setNotice('布局失败，原位置已保留'),
  })
  const openNode = (id?: string) => {
    setAssistant(false)
    select(id)
    setSide(id ? 'inspector' : 'none')
  }
  const removeSelected = () => {
    if (node) {
      edit(remove(node.id))
      openNode()
    }
  }
  const add = (type: NodeType, at?: Point) => {
    append(store, type, at)
    setSide('none')
    if (!at) requestAnimationFrame(() => void flow.fitView(fitOptions))
  }
  const focus = (id: string) => {
    openNode(id)
    const p = doc.layout[id]
    // The panel and inspector can both change the canvas bounds on this click.
    // Wait for ResizeObserver to publish the new size before centering.
    if (p)
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (store.getState().selected !== id) return
          void flow.setCenter(p.x + 105, p.y + 35, { zoom: 1, duration: 200 })
        }),
      )
  }
  function requestCheck() {
    if (preview) return
    setAssistant(true)
    setCheckTarget({ doc })
    setSide('inspector')
  }
  const save = useMutation({
    mutationFn: async (source: WorkflowDocument) => {
      const document = { ...source, viewport: flow.getViewport() }
      const result = await api(
        path + '/draft',
        { title: saved.title, brief: saved.brief, baseRevision: saved.revision, document },
        'PUT',
      )
      return detailSchema.parse(result)
    },
    onSuccess: (result, source) => {
      store.getState().savedAs(result, source)
      void queryClient.invalidateQueries({ queryKey: ['drafts', user] })
      setNotice('已保存修订 ' + result.revision)
    },
    onError: (e) => {
      if (!(e instanceof ApiError && e.status === 409)) setNotice('保存失败，请检查连接后重试')
    },
  })
  const copy = useMutation({
    mutationFn: async () => {
      const title = saved.title.slice(0, 76).replace(/[\uD800-\uDBFF]$/, '') + '（副本）'
      const document = { ...doc, viewport: flow.getViewport() }
      return detailSchema.parse(
        await api('/workflows', { title, brief: saved.brief, document }),
      )
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['drafts', user] })
      store.getState().savedAs(result, doc)
      location.hash = '/workflows/' + result.id
    },
  })
  const closeConflict = () => {
    if (!copy.isPending) {
      save.reset()
      copy.reset()
    }
  }
  function submit() {
    if (invalid.length) {
      requestCheck()
      return
    }
    if (!save.isPending) save.mutate(doc)
  }
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 3500)
    return () => clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    if (!dirty) return
    function guard(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [dirty])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (document.querySelector('.editor dialog[open]')) return
      if (preview && e.key === 'Escape') {
        showPreview(undefined)
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (!preview) submit()
        return
      }
      if ((e.target as HTMLElement).closest('input,textarea,select,dialog,.lab')) return
      if (preview) return
      if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
        e.preventDefault()
        if (e.shiftKey || e.key.toLowerCase() === 'y') redo()
        else undo()
        return
      }
      if (node && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault()
        removeSelected()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  return (
    <main className="editor" data-side={side} data-dirty={dirty}>
      <header className="studioHeader">
        <button aria-label="返回工作台" title="返回工作台" onClick={() => (location.hash = '')}>
          <ArrowLeft size={18} />
        </button>
        <div className="studioTitle">
          <h1>{saved.title}</h1>
          <span>
            修订 {saved.revision} · {dirty ? '未保存' : '已保存'}
          </span>
        </div>
        <div className="studioTools">
          <button
            aria-label="撤销"
            title="撤销 (⌘/Ctrl Z)"
            onClick={undo}
            disabled={!!preview || !past.length}
          >
            <Undo2 size={17} />
          </button>
          <button
            aria-label="重做"
            title="重做 (⌘/Ctrl Shift Z)"
            onClick={redo}
            disabled={!!preview || !future.length}
          >
            <Redo2 size={17} />
          </button>
          <button
            aria-label="自动布局"
            title="自动布局"
            onClick={() => layout.mutate(doc)}
            disabled={!!preview || !doc.definition.nodes.length || layout.isPending}
          >
            <Network size={16} />
            <span>{layout.isPending ? '布局中' : '自动布局'}</span>
          </button>
          {!preview && (
            <Transfer
              store={store}
              invalid={!!invalid.length}
              notify={setNotice}
              applied={() =>
                openNode(
                  store.getState().doc.definition.nodes.find((n) => n.type === 'condition')?.id,
                )
              }
            />
          )}
          <button
            aria-label="编排助手"
            title="编排助手"
            aria-description={
              doc.definition.nodes.length && issues.length
                ? `${issues.length} 个流程错误`
                : undefined
            }
            className="assistantToggle"
            aria-pressed={assistant}
            onClick={() => {
              setAssistant(!assistant)
              setSide(assistant ? 'none' : 'inspector')
            }}
          >
            <Sparkles size={16} />
            <span>编排助手</span>
            {!!doc.definition.nodes.length && issues.length > 0 && (
              <i aria-hidden="true">{issues.length}</i>
            )}
          </button>
          <button
            aria-label="活动预演"
            title="活动预演"
            aria-pressed={lab}
            disabled={!!preview && !lab}
            onClick={() => {
              setRiskSource(undefined)
              setLab(!lab)
              setSide('none')
              setTrail([])
              requestAnimationFrame(() => void flow.fitView(fitOptions))
            }}
          >
            <FlaskConical size={16} />
            <span>活动预演</span>
          </button>
          <button className="primary" disabled={!!preview || save.isPending} onClick={submit}>
            <Save size={16} />
            {save.isPending ? '保存中' : '保存'}
          </button>
        </div>
      </header>
      <div className="studioBody">
        <div className="smallScreen sideToggles">
          <button onClick={() => setSide('palette')}>
            <PanelLeft size={15} />
            节点库
          </button>
          <button
            onClick={() => {
              setAssistant(false)
              setSide('inspector')
            }}
          >
            <PanelRight size={15} />
            属性
          </button>
        </div>
        <Palette
          readOnly={!!preview}
          add={add}
          count={doc.definition.nodes.length}
          close={() => setSide('none')}
        />
        <Canvas
          store={store}
          issues={issues}
          select={openNode}
          add={add}
          trail={lab ? trail : undefined}
          preview={preview}
          showPreview={showPreview}
        />
        <Copilot
          store={store}
          open={assistant}
          preview={preview?.patch}
          showPreview={showPreview}
          checkTarget={checkTarget}
          editNode={focus}
          simulate={(risks) => {
            setRiskSource({ doc, risks })
            setLab(true)
            setSide('none')
          }}
          close={() => {
            setAssistant(false)
            setSide('none')
          }}
        />
        {!assistant && (
          <Inspector
            store={store}
            doc={doc}
            node={node}
            issues={issues}
            onDelete={removeSelected}
            close={() => setSide('none')}
            brief={saved.brief}
          />
        )}
      </div>
      {lab && (
        <SimulationLab
          key={saved.id}
          title={saved.title}
          dirty={dirty}
          risks={riskSource?.doc === doc ? riskSource.risks : []}
          workflowId={saved.id}
          document={doc}
          brief={saved.brief}
          revision={saved.revision}
          invalid={issues.length > 0}
          check={preview || !doc.definition.nodes.length ? undefined : requestCheck}
          focus={focus}
          highlight={setTrail}
          close={(denied) => {
            if (denied) setNotice('当前活动已不可访问，预演内容已清除。')
            setTrail([])
            setLab(false)
            document.querySelector<HTMLButtonElement>('button[aria-label="活动预演"]')?.focus()
            requestAnimationFrame(() => void flow.fitView(fitOptions))
          }}
        />
      )}
      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
      {save.error instanceof ApiError && save.error.status === 409 && (
        <Dialog title="草稿修订冲突" close={closeConflict}>
          <p>
            修订 {saved.revision}{' '}
            已过期，其他页面保存的内容未被覆盖。你可以继续编辑，或将当前画布另存为独立草稿。
          </p>
          <RemoteComparison id={saved.id} local={{ ...saved, document: doc }} />
          {copy.isError && <p role="alert">副本保存失败，请稍后重试。</p>}
          <div className="actions">
            <button className="secondary" disabled={copy.isPending} onClick={closeConflict}>
              继续编辑
            </button>
            <button
              className="primary"
              disabled={copy.isPending || !!invalid.length}
              onClick={() => copy.mutate()}
            >
              另存为副本
            </button>
          </div>
        </Dialog>
      )}
    </main>
  )
}
