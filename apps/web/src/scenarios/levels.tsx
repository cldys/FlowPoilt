import { useState } from 'react'
import type { Scene, SceneAction } from '@flowpilot/contracts'
type User = Extract<SceneAction, { action: 'levels' }>['users'][number]
const members: User[] = ['U02', 'U03', 'U04', 'U05']
export function Levels({
  scene,
  act,
  busy,
}: {
  scene: Scene
  act: (cmd: SceneAction) => void
  busy: boolean
}) {
  const n = scene.draft.definition.nodes.find((n) => n.id === 'medium')
  const test = n?.type === 'condition' && n.config.when.rules[0]
  const [cutoff, set] = useState<3 | 4>(test && 'field' in test && test.value === 4 ? 4 : 3)
  const [users, pick] = useState(() =>
    members.filter((id) => !scene.current || scene.current.events.some((e) => e.userId === id)),
  )
  return (
    <>
      <div className="scPeople">
        {members.map((id, i) => (
          <label key={id}>
            <input
              type="checkbox"
              checked={users.includes(id)}
              onChange={() =>
                pick(users.includes(id) ? users.filter((u) => u !== id) : [...users, id])
              }
            />
            {id} · LV{i + 2}
          </label>
        ))}
      </div>
      <label>
        50 元券的最低等级
        <select value={cutoff} onChange={(e) => set(e.target.value === '4' ? 4 : 3)}>
          <option value="3">LV3</option>
          <option value="4">LV4</option>
        </select>
      </label>
      <p>试着把门槛改为 LV4，观察 LV3 的去向。</p>
      <button
        className="primary"
        disabled={!users.length || busy}
        onClick={() => act({ action: 'levels', users, cutoff })}
      >
        运行所选 {users.length} 人
      </button>
    </>
  )
}
