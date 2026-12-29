import { useQuery, useMutation } from '@tanstack/react-query'
import { approverSchema } from '@flowpilot/contracts'
import { api } from './api'
import './approvals.css'

export default function Settings() {
  const users = useQuery({
    queryKey: ['approvers'],
    gcTime: 0,
    queryFn: async () => approverSchema.array().parse(await api('/approvers')),
  })
  const revoke = useMutation({
    mutationFn: (id: string) => api('/approvers/' + id + '/revoke', {}),
    onSuccess: () => users.refetch(),
  })
  return (
    <section className="approvals">
      <div className="pageTitle">
        <h1>系统设置</h1>
      </div>
      <div className="roleBox">
        <h2>审批角色管理</h2>
        {users.isPending && <p>正在读取审批人员…</p>}
        {users.data?.map((u) => (
          <div key={u.id}>
            <span>{u.name}</span>
            <button
              disabled={revoke.isPending}
              onClick={() => {
                if (
                  confirm(
                    '撤销 ' +
                      u.name +
                      ' 的审批人员角色？已打开的申请也会立即失去该角色的权限。',
                  )
                )
                  revoke.mutate(u.id)
              }}
            >
              撤销角色
            </button>
          </div>
        ))}
        {users.data?.length === 0 && <p>没有审批人员角色可撤销。</p>}
        {(users.isError || revoke.isError) && <p role="alert">请检查权限并刷新。</p>}
      </div>
    </section>
  )
}
