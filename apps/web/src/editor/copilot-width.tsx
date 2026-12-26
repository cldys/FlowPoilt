import { useEffect, useRef, useState } from 'react'
import { Maximize2, Minimize2 } from 'lucide-react'

const key = 'flowpilot.copilot.width'
const min = 360
const max = 680

function readWidth() {
  try {
    const width = Number(localStorage.getItem(key))
    return width >= min && width <= max ? width : undefined
  } catch {
    return undefined
  }
}

export function useCopilotWidth(open: boolean) {
  const [viewport, setViewport] = useState(window.innerWidth)
  const [preferred, setPreferred] = useState(readWidth)
  const [expanded, setExpanded] = useState(false)
  const [dragWidth, setDragWidth] = useState<number>()
  const drag = useRef<number | null>(null)
  useEffect(() => {
    if (!open) {
      setExpanded(false)
      return
    }
    const resize = () => setViewport(window.innerWidth)
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [open])
  if (!open || viewport <= 960) return {}

  // Reserve space for the palette and at least 400px of canvas on smaller desktops.
  const limit = Math.max(min, Math.min(max, viewport - 640))
  const clamp = (value: number) => Math.round(Math.min(limit, Math.max(min, value)))
  const fallback =
    viewport >= 2240 ? 560 : viewport >= 1680 ? 520 : viewport >= 1440 ? 440 : 400
  const normal = clamp(preferred ?? fallback)
  const width = expanded ? Math.max(normal, Math.round(viewport * 0.45)) : (dragWidth ?? normal)
  const label = expanded ? '还原助手' : '展开助手'
  function change(next?: number) {
    const value = next == null ? undefined : clamp(next)
    if (value === normal) return
    setPreferred(value)
    try {
      if (value === undefined) localStorage.removeItem(key)
      else localStorage.setItem(key, String(value))
    } catch {
      // Storage may be unavailable. Keep the preference for this editor session.
    }
  }
  return {
    width,
    expanded,
    toggle: (
      <button title={label} aria-label={label} onClick={() => setExpanded(!expanded)}>
        {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
      </button>
    ),
    separator: !expanded && (
      <div
        className="aiResize"
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="调整助手宽度"
        aria-valuemin={min}
        aria-valuemax={limit}
        aria-valuenow={width}
        title="拖动调整宽度，双击恢复默认"
        onDoubleClick={() => change()}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          drag.current = event.clientX + width
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          if (drag.current !== null) setDragWidth(clamp(drag.current - event.clientX))
        }}
        onPointerUp={(event) => {
          if (drag.current !== null) change(drag.current - event.clientX)
        }}
        onLostPointerCapture={() => {
          drag.current = null
          setDragWidth(undefined)
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight') change(width - 16)
          else if (event.key === 'ArrowLeft') change(width + 16)
          else if (event.key === 'Home') change(min)
          else if (event.key === 'End') change(limit)
          else if (event.key === 'Enter') change()
          else return
          event.preventDefault()
        }}
      />
    ),
  }
}
