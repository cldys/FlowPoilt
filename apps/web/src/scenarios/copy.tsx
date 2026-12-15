import { useMutation } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Copy } from 'lucide-react'
import { type Profile, type Scene, copyScene } from '@flowpilot/contracts'
import { api, queryClient } from '../api'
const storage = 'flowpilot.scenario.copy'
function intent(s: Scene, guest: boolean) {
  const { id, generation, revision, runId } = s
  return {
    id,
    title: s.seed.card.title,
    body: { generation, revision, runId, key: crypto.randomUUID(), guest },
  }
}
function pending() {
  try {
    const value = JSON.parse(sessionStorage.getItem(storage) ?? 'null')
    if (
      value &&
      typeof value.title === 'string' &&
      /^[a-f0-9-]{36}$/.test(value.id) &&
      value.body?.guest &&
      copyScene.safeParse(value.body).success
    )
      return value as ReturnType<typeof intent>
  } catch {}
}
export function CopyDraft({
  scene,
  user,
  busy,
}: {
  scene?: Scene
  user?: Profile
  busy?: boolean
}) {
  const [guest] = useState(() => (scene ? undefined : pending()))
  const source = useMemo(() => (scene ? intent(scene, !user) : guest), [scene, guest, user])
  const copy = useMutation({
    mutationFn: async ({ id, body }: ReturnType<typeof intent>) =>
      api('/scenario-sessions/' + id + '/copy-draft', body),
    onSuccess: (result) => {
      sessionStorage.removeItem(storage)
      void queryClient.invalidateQueries({ queryKey: ['drafts'] })
      location.hash = '/workflows/' + result.id
    },
  })
  if (!source) return <p>没有待复制的访客流程，请返回场景中心。</p>
  const allowed = user?.permissions.includes('workflow:manage-own')
  return (
    <section className="scBox">
      <h2>{scene ? '保留这份流程' : '复制访客流程 · ' + guest?.title}</h2>
      <p>仅复制当前流程定义和布局。样本、故障设置、报告及审批记录均不带入。</p>
      {user && !allowed ? (
        <p role="alert">当前账号没有创建草稿的权限。</p>
      ) : (
        <button
          className="scBtn"
          style={{ marginTop: 14 }}
          disabled={copy.isPending || busy}
          onClick={() => {
            if (!user) {
              sessionStorage.setItem(storage, JSON.stringify(source))
              location.hash = '/login/copy'
            } else copy.mutate(source)
          }}
        >
          <Copy size={15} />
          {user ? '另存为草稿' : '登录后另存为草稿'}
        </button>
      )}
      {copy.isError && <p role="alert">副本已变化或无法访问，请返回原场景核对后再试。</p>}
      {!scene && (
        <button
          className="scBtn"
          onClick={() => {
            sessionStorage.removeItem(storage)
            location.hash = '/scenarios'
          }}
        >
          取消并返回
        </button>
      )}
    </section>
  )
}
