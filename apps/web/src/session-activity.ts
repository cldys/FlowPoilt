import { useEffect } from 'react'
import { api } from './api'

const events = ['click', 'pointermove', 'keydown', 'input', 'wheel']
const quietMs = 1000
const intervalMs = 15_000

export function useSessionActivity(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: number | undefined
    let lastSent = -Infinity
    let lastInput = 0
    let pending = false
    let sending = false

    // Send the first interaction immediately. Coalesce a burst, including its last edit.
    function report() {
      window.clearTimeout(timer)
      if (!pending || sending || signal.aborted) return
      const now = Date.now()
      const age = now - lastInput
      // A delayed timer after the PC wakes up is not evidence of fresh activity.
      if (age > intervalMs) {
        pending = false
        return
      }
      const delay = Math.min(lastSent + intervalMs - now, quietMs - age)
      if (!document.hidden && delay > 0) {
        timer = window.setTimeout(report, delay)
        return
      }
      pending = false
      sending = true
      lastSent = now
      void api('/auth/activity', {}, 'POST', signal)
        .catch(() => {
          // The API handles 401. Retry transient failures only on a new interaction.
          lastSent = -Infinity
        })
        .finally(() => {
          sending = false
          report()
        })
    }
    function onActivity(event: Event) {
      if (!event.isTrusted || document.hidden) return
      if (event instanceof PointerEvent && event.type === 'pointermove' && !event.buttons)
        return
      if (event.target instanceof Element && event.target.closest('.exit')) return
      lastInput = Date.now()
      pending = true
      report()
    }
    for (const type of events)
      window.addEventListener(type, onActivity, { capture: true, passive: true, signal })
    // Flush only outstanding foreground edits before the browser suspends timers.
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) report()
      },
      { signal },
    )
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [enabled])
}
