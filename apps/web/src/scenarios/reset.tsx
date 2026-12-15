import { useRef } from 'react'
import { RotateCcw } from 'lucide-react'
export function Reset({
  names,
  confirm,
  busy,
  all = false,
}: {
  names: string[]
  confirm: () => void
  busy: boolean
  all?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const title = all ? '重置我的全部体验' : '重置当前场景'
  return (
    <>
      <button
        className="scBtn scReset"
        disabled={busy || !names.length}
        onClick={() => ref.current?.showModal()}
      >
        <RotateCcw size={14} />
        {title}
      </button>
      <dialog className="scDialog" ref={ref} aria-label={title}>
        <h2>{title}？</h2>
        <p>
          以下体验将恢复初始流程、时钟和库存，已有报告会被清除。另存的草稿与已发布活动保持不变。
        </p>
        <ul>
          {names.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
        <div className="scActions">
          <button className="scBtn" onClick={() => ref.current?.close()}>
            取消
          </button>
          <button
            className="primary"
            disabled={busy}
            onClick={() => {
              ref.current?.close()
              confirm()
            }}
          >
            确认重置
          </button>
        </div>
      </dialog>
    </>
  )
}
