import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Citation } from '@flowpilot/contracts'
import { api } from '../api'

export function Reference({ item }: { item: Citation }) {
  const [open, setOpen] = useState(false)
  const original = useQuery<{ body: string }>({
    queryKey: ['source', item.id],
    enabled: open,
    queryFn: () => api('/knowledge/' + item.id),
    gcTime: 0,
  })
  return (
    <div>
      <button className="aiHint" onClick={() => setOpen(!open)} aria-expanded={open}>
        出处 · {item.title} · 第 {item.ordinal} 段
        {item.rerankScore !== undefined && ' · 百炼重排'}
      </button>
      {open &&
        (original.isError ? (
          <p>文档已不可用</p>
        ) : original.isPending || original.isFetching ? (
          <p>读取中…</p>
        ) : (
          <blockquote>
            {original.data.body.split(item.quote).map((piece, i) => (
              <span key={i}>
                {i > 0 && <mark>{item.quote}</mark>}
                {piece}
              </span>
            ))}
          </blockquote>
        ))}
    </div>
  )
}
