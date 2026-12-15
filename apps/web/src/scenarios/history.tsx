import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { ArrowLeft, History } from 'lucide-react'
import type { Scene, SceneRun } from '@flowpilot/contracts'
import { api } from '../api'
import { Report } from './report'
export function HistoryLink({ scene, open }: { scene: Scene; open: (id: string) => void }) {
  const [selected, set] = useState(scene.history[1]?.id ?? scene.runId!)
  return (
    <section className="scBox">
      <h2>
        <History size={17} />
        历史报告
      </h2>
      <select aria-label="报告轮次" value={selected} onChange={(e) => set(e.target.value)}>
        {scene.history.map((v, i) => (
          <option key={v.id} value={v.id}>
            第 {scene.history.length - i} 轮 · {v.done ? '已结束' : '进度快照'}
          </option>
        ))}
      </select>
      <button className="scBtn" onClick={() => open(selected)}>
        只读回放
      </button>
    </section>
  )
}
export function Replay({ scene, id, back }: { scene: Scene; id: string; back: () => void }) {
  const query = useQuery<SceneRun>({
    queryKey: ['scReplay', scene.id, scene.generation, id],
    queryFn: () => api('/scenario-sessions/' + scene.id + '/runs/' + id),
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  const r = query.data
  const no = scene.history.length - scene.history.findIndex((h) => h.id === id)
  return (
    <div className="scReplay">
      <button className="scBack" onClick={back}>
        <ArrowLeft size={16} />
        返回当前副本
      </button>
      <div className="scTitle">
        <h1>第 {no} 轮 · 只读回放</h1>
        <small>{scene.seed.card.title}</small>
      </div>
      {query.isError ? (
        <p role="alert">报告已失效或不可访问，请重新加载。</p>
      ) : r ? (
        <>
          <p className="scGoal">
            {r.assertions
              ? r.assertions.filter((a) => !a.differences.length).length +
                ' / ' +
                r.assertions.length +
                ' 笔符合预期'
              : '进度快照'}
            　·　剩余库存 {r.state.inventory[0]?.remaining ?? '—'}　·　
            {new Date(r.createdAt).toLocaleString('zh-CN')}
          </p>
          <Report scene={scene} run={r} />
        </>
      ) : (
        <p>正在打开报告…</p>
      )}
    </div>
  )
}
