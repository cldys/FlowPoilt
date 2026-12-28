import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown } from 'lucide-react'
import type { Turn } from './copilot'

function distanceToBottom(log: HTMLElement) {
  return log.scrollHeight - log.clientHeight - log.scrollTop
}

export function useCopilotScroll(open: boolean, turns: Turn[]) {
  const ref = useRef<HTMLDivElement>(null)
  const [away, setAway] = useState(false)
  const following = useRef(true)
  const destination = useRef<number | null>(null)

  function track() {
    const log = ref.current
    if (!log || !log.clientHeight) return
    const bottom = distanceToBottom(log) <= 2
    if (destination.current !== null) {
      // More text can arrive while the native smooth scroll is in flight.
      if (!bottom && log.scrollTop < destination.current - 2) return
      destination.current = null
      log.scrollTop = log.scrollHeight
      following.current = true
    } else {
      following.current = bottom
    }
    setAway(!following.current)
  }

  function resume() {
    const log = ref.current
    if (!log) return
    destination.current = log.scrollHeight - log.clientHeight
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    log.scrollTo({ top: log.scrollHeight, behavior: reduce ? 'instant' : 'smooth' })
    track()
  }

  useLayoutEffect(() => {
    following.current = true
    destination.current = null
    setAway(false)
  }, [turns.length])

  useLayoutEffect(() => {
    const log = ref.current
    const current = turns.at(-1)
    if (!open || !log || !current) return
    if (current.check) {
      const report = log.querySelector('article:last-child .flowReport')
      if (report)
        log.scrollTop +=
          report.getBoundingClientRect().top - log.getBoundingClientRect().top - 8
    } else if (following.current) {
      // Keep review findings, proposal actions and recovery controls in view.
      const showStart =
        current.state !== 'active' && (current.review || current.patch || current.error)
      const result = showStart && log.querySelector('article:last-child .aiTrace')
      if (result) {
        log.scrollTop +=
          result.getBoundingClientRect().top - log.getBoundingClientRect().top - 8
      } else {
        log.scrollTop = log.scrollHeight
      }
    }
    track()
  }, [open, turns])

  useLayoutEffect(() => {
    const log = ref.current
    if (!open || !log) return
    const observer = new ResizeObserver(() => {
      if (following.current) log.scrollTop = log.scrollHeight
      track()
    })
    observer.observe(log)
    return () => observer.disconnect()
  }, [open])

  return {
    logProps: {
      ref,
      onScroll: track,
      onScrollEnd() {
        // User input may interrupt a smooth return before it reaches its target.
        destination.current = null
        track()
      },
    },
    jump: away && !turns.at(-1)?.check && (
      <div className="aiScrollActions">
        <button type="button" title="回到底部" aria-label="回到底部" onClick={resume}>
          <ArrowDown size={18} aria-hidden />
        </button>
      </div>
    ),
  }
}
