import { useQuery } from '@tanstack/react-query'
import { healthSchema } from '@flowpilot/contracts'
export function ServiceStatus() {
  const { data, isPending, isError } = useQuery({
    queryKey: ['health'],
    refetchInterval: 5000,
    retry: false,
    queryFn: async () =>
      healthSchema.parse(
        await (await fetch('/api/health', { signal: AbortSignal.timeout(4000) })).json(),
      ),
  })
  const issue =
    data &&
    Object.entries(data.checks)
      .filter(([, ok]) => !ok)
      .map(([key]) => key)
      .join('、')
  const state = isPending
    ? '连接中'
    : isError
      ? 'API 离线'
      : data.ready
        ? '服务正常'
        : issue + ' 未就绪'
  return (
    <span role="status" className="service" data-ready={!!data?.ready && !isError}>
      {state}
    </span>
  )
}
