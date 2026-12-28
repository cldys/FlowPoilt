import type { AiEvent, AiInput } from '@flowpilot/contracts'
import { ApiError } from '../api'

export type Session = {
  id: string
  available: boolean
  online?: boolean
  modelLabel: string
  cloudSearch: boolean
}

export async function messages(
  id: string,
  input: AiInput,
  signal: AbortSignal,
  emit: (e: AiEvent) => void,
) {
  const res = await fetch('/api/ai/sessions/' + id + '/messages', {
    signal,
    method: 'POST',
    headers: { 'X-FlowPilot': 'web', 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!res.ok || !res.body) throw new ApiError(res.status)
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) throw Error()
    const frames = (buffer + value).split('\n\n')
    buffer = frames.pop()!
    for (const frame of frames) {
      if (!frame.startsWith('data: ')) continue
      const event: AiEvent = JSON.parse(frame.slice(6))
      signal.throwIfAborted()
      emit(event)
      if (event.type === 'done' || event.type === 'error') return
    }
  }
}
