import { useEffect, useRef, useState } from 'react'
import { ChevronDown, History, Settings, UserRound } from 'lucide-react'
import './avatar-menu.css'

export function AvatarMenu({
  name,
  tab,
  admin,
}: {
  name: string
  tab: string
  admin: boolean
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    function dismiss(event: Event) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const items = Array.from(
          root.current!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
        )
        const current = items.findIndex((item) => item === document.activeElement)
        items[
          (current + items.length + (event.key === 'ArrowDown' ? 1 : -1)) % items.length
        ]?.focus()
      }
      if (event.key === 'Escape') {
        setOpen(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('focusin', dismiss)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('focusin', dismiss)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="who" ref={root}>
      <button
        ref={trigger}
        className="avatarButton"
        aria-label={name + '的个人菜单'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? 'avatar-menu' : undefined}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setOpen(true)
          }
        }}
      >
        <UserRound size={30} aria-hidden="true" />
        <span>{name}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {open && (
        <div id="avatar-menu" role="menu" aria-label="个人菜单">
          <button
            role="menuitem"
            tabIndex={-1}
            autoFocus
            aria-current={tab === 'history' ? 'page' : undefined}
            onClick={() => {
              setOpen(false)
              trigger.current?.focus()
              location.hash = '/activity'
            }}
          >
            <History size={16} aria-hidden="true" />
            操作记录
          </button>
          {admin && (
            <button
              role="menuitem"
              tabIndex={-1}
              aria-current={tab === 'settings' ? 'page' : undefined}
              onClick={() => {
                setOpen(false)
                trigger.current?.focus()
                location.hash = '/settings'
              }}
            >
              <Settings size={16} aria-hidden="true" />
              系统设置
            </button>
          )}
        </div>
      )}
    </div>
  )
}
