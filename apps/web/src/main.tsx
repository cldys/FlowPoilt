import { createRoot } from 'react-dom/client'
import { QueryClientProvider, useMutation, useQuery } from '@tanstack/react-query'
import { logout, me, queryClient } from './api'
import { Workspace } from './workspace'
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
    <Workspace
      key={user.data.id}
      who={user.data}
      onExit={() => exit.mutate()}
      exiting={exit.isPending}
      exitFailed={exit.isError}
    />
  )
}

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <App />
  </QueryClientProvider>,
)
