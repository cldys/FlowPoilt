import { createRoot } from 'react-dom/client'
import { QueryClientProvider, useMutation, useQuery } from '@tanstack/react-query'
import { logout, me, queryClient } from './api'
import { Brand } from './brand'
import { Login } from './login'
import './style.css'

function App() {
  const user = useQuery({ queryKey: ['profile'], queryFn: me, refetchInterval: 60000 })
  const exit = useMutation({ mutationFn: logout })
  if (user.isPending) return <main className="loading">正在连接工作台…</main>
  if (user.isError)
    return (
      <main className="loading">
        <p>无法连接工作台</p>
        <button className="primary" onClick={() => void user.refetch()}>
          重新连接
        </button>
      </main>
    )
  if (!user.data) return <Login />
  return (
    <main className="account">
      <Brand />
      <h1>你好，{user.data.displayName}</h1>
      <p>{user.data.email}</p>
      <p>{user.data.roles.join('、') || '暂无角色'}</p>
      <button className="primary" onClick={() => exit.mutate()}>
        退出登录
      </button>
      {exit.isError && <p role="alert">退出失败，请重试。</p>}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <App />
  </QueryClientProvider>,
)
