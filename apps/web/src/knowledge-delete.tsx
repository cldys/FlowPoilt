import { useLayoutEffect, useRef } from 'react'

export function DeleteDialog({
  heading,
  message,
  busy,
  error,
  close,
  confirm,
}: {
  heading: string
  message: string
  busy: boolean
  error: boolean
  close: () => void
  confirm: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  return (
    <dialog
      className="draftDialog campaignDialog"
      ref={dialog}
      aria-labelledby="delete-title"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <h2 id="delete-title">{heading}</h2>
      <p>{message}</p>
      {error && <p role="alert">删除失败，请重试。</p>}
      <div className="actions">
        <button className="secondary" disabled={busy} onClick={close}>
          取消
        </button>
        <button className="primary qaRemove" disabled={busy} onClick={confirm}>
          {busy ? '正在删除…' : '确认删除'}
        </button>
      </div>
    </dialog>
  )
}
