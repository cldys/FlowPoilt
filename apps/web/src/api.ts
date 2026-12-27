import { QueryClient, useQuery } from '@tanstack/react-query'
import {
  approvalSummary,
  campaignSummary,
  profileSchema,
  type LoginInput,
} from '@flowpilot/contracts'

export class ApiError extends Error {
  constructor(readonly status: number) {
    super(
      status === 401
        ? '登录已失效'
        : status === 403
          ? '当前账号没有操作权限'
          : status === 429
            ? '尝试次数较多，请稍后再试'
            : '暂时无法完成操作，请重试',
    )
  }
}
export const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
export async function api(
  path: string,
  body?: unknown,
  method = body ? 'POST' : 'GET',
  signal?: AbortSignal,
) {
  // A knowledge query may wait for both embedding and reranking (15s each).
  const timeout = AbortSignal.timeout(path === '/knowledge/ask' ? 35000 : 8000)
  const result = await fetch('/api' + path, {
    method,
    headers: { 'X-FlowPilot': 'web', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (!result.ok) {
    if (result.status === 401 && path !== '/auth/login') {
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'profile' })
      queryClient.setQueryData(['profile'], null)
    }
    throw new ApiError(result.status)
  }
  return result.status === 204 ? null : result.json()
}
export function useCampaigns(user: string) {
  return useQuery({
    queryKey: ['drafts', user],
    queryFn: async () => campaignSummary.array().parse(await api('/workflows?includeStatus=1')),
    gcTime: 0,
  })
}
export function useApprovals(user: string, enabled = true) {
  return useQuery({
    queryKey: ['approvals', user],
    queryFn: async () => approvalSummary.array().parse(await api('/approvals')),
    enabled,
    gcTime: 0,
  })
}
export async function me() {
  try {
    return profileSchema.parse(await api('/me'))
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null
    throw e
  }
}
export async function login(user: LoginInput) {
  await api('/auth/login', user)
  return profileSchema.parse(await api('/me'))
}
export async function logout() {
  try {
    await api('/auth/logout', {})
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 401)) throw e
  }
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'profile' })
  queryClient.setQueryData(['profile'], null)
}
