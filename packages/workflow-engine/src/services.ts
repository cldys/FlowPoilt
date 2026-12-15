import type { WorkflowNode, WorkflowDefinition } from '@flowpilot/contracts'
import { EngineError } from './error'
import type { Values, Outputs } from './index'

export type TriggerEvent = { eventId: string; userId: string } & (
  | { type: 'user.registered' | 'manual' }
  | { type: 'order.paid'; orderId: string; paidAmountFen: number }
)
export type QueryNode = Extract<WorkflowNode, { type: 'orders' | 'user' }>
export type ActionNode = Extract<WorkflowNode, { type: 'points' | 'sms' | 'coupon' }>
export type AiNode = Extract<WorkflowNode, { type: 'classify' | 'copy' }>
export type NodeServices = {
  ai?: (node: AiNode) => Promise<ServiceReply>
  couponIssued?: boolean
  now: () => number
  query: (node: QueryNode) => Values | Promise<Values>
  action: (node: ActionNode) => string | Promise<string>
  category?: (categories: string[]) => string
}
export type ServiceReply = { output: Values; outcome?: string; wake?: Date }
const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
export function couponLimitKey(
  limit: 'campaign' | 'day' | 'order',
  event: TriggerEvent,
  at: Date | number,
) {
  if (limit === 'campaign') return limit
  if (limit === 'day') return 'day/' + localDay.format(at)
  return 'order/' + (event.type === 'order.paid' ? event.orderId : event.eventId)
}
export function endReason(
  definition: WorkflowDefinition,
  outputs: Outputs,
  nodeId: string,
  fallback: string,
) {
  const parent = definition.edges.find((e) => e.target === nodeId)
  const previous = parent && outputs[parent.source]
  return previous?.issued === false ? String(previous.outcome) : fallback
}
export async function performRequest(
  node: WorkflowNode,
  event: TriggerEvent,
  services: NodeServices,
): Promise<ServiceReply> {
  const base = { eventId: event.eventId, userId: event.userId }
  switch (node.type) {
    case 'manual':
    case 'register':
      return { output: base }
    case 'paid':
      if (event.type !== 'order.paid') throw new Error('支付触发缺少订单')
      return { output: { ...base, orderId: event.orderId, paidAmountFen: event.paidAmountFen } }
    case 'user':
    case 'orders':
      return { output: await services.query(node) }
    case 'coupon':
    case 'points':
    case 'sms': {
      const outcome = await services.action(node)
      return { output: node.type === 'coupon' ? { issued: outcome === '已发放' } : {}, outcome }
    }
    case 'delay':
    case 'until': {
      const now = services.now()
      const ms =
        node.type === 'delay'
          ? now +
            node.config.duration *
              { seconds: 1000, minutes: 60000, hours: 3600000, days: 86400000 }[
                node.config.unit
              ]
          : Date.parse(node.config.at)
      if (!Number.isFinite(new Date(ms).getTime()))
        throw new EngineError([
          { nodeId: node.id, field: 'duration', message: '等待时间超出范围' },
        ])
      return { output: {}, wake: ms > now ? new Date(ms) : undefined }
    }
    case 'copy':
      if (services.ai) return services.ai(node)
      return {
        output: {
          text: (node.config.prompt.includes('回访') || services.couponIssued === false
            ? '好久不见，欢迎回来看看最近的新动态。'
            : '您有一张优惠券待使用。'
          ).slice(0, node.config.maxLength),
        },
        outcome: '预置文案',
      }
    case 'classify':
      if (services.ai) return services.ai(node)
      return {
        output: {
          category: services.category?.(node.config.categories) ?? node.config.categories[0]!,
        },
        outcome: '预置分类',
      }
    default:
      throw new Error('内部节点不能调用服务')
  }
}
