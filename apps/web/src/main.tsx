import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ServiceStatus } from './health'

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient()}>
    <main>
      <h1>FlowPilot</h1>
      <ServiceStatus />
    </main>
  </QueryClientProvider>,
)
