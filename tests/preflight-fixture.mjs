import { randomUUID } from 'node:crypto'

export const rehearsalRequest = (count = 1, options = {}) => ({
  version: 3,
  requestId: randomUUID(),
  mode: 'new',
  count,
  ...options,
})

export function candidate(context, paidAmountFen = 10000) {
  const startAt = '2026-12-16T08:00:00+08:00'
  const condition = context.nodes.find((n) => n.type === 'condition')
  const rule = condition.config?.when.rules.find((r) => r.field?.endsWith('.paidAmountFen'))
  const amount = context.nodes.find((n) => n.type === 'coupon')?.config.amountFen
  const boundary = rule?.value === paidAmountFen
  const eligible = rule && (paidAmountFen > rule.value || (boundary && rule.operator === 'gte'))
  const source = eligible ? context.nodes.find((n) => n.type === 'coupon') : condition
  const reason = context.edges?.find(
    (e) => e.source === source?.id && e.sourcePort === (eligible ? 'next' : 'no'),
  )?.target
  return {
    purpose: '检查支付门槛',
    ...(boundary && {
      question: '本次购买是否应当发券？',
      risk: { eventId: 'E1', field: 'couponsFen' },
    }),
    targetNodeId: condition.id,
    check: 'business',
    angles: ['金额边界'],
    sample: {
      name: '会员支付 ' + paidAmountFen / 100 + ' 元',
      initialState: {
        startAt,
        openingStock: 2,
        users: [{ userId: 'A', isMember: true }],
      },
      expected: [
        {
          eventId: 'E1',
          userId: 'A',
          orderId: 'O1',
          couponsFen: eligible && amount ? [amount] : [],
          points: 0,
          sms: 0,
          reason,
        },
      ],
      events: [
        {
          type: 'order.paid',
          eventId: 'E1',
          userId: 'A',
          orderId: 'O1',
          paidAmountFen,
          occurredAt: startAt,
        },
      ],
    },
  }
}

export function controlledOnline(t, reply) {
  const cfg = {
    FLOWPILOT_AI_PROVIDER: 'deepseek',
    DEEPSEEK_API_KEY: 'fixture-only',
    DEEPSEEK_MODEL: 'deepseek-flash',
  }
  for (const key of Object.keys(cfg)) {
    const prev = process.env[key]
    t.after(() => {
      if (prev === undefined) delete process.env[key]
      else process.env[key] = prev
    })
  }
  Object.assign(process.env, cfg)
  const real = globalThis.fetch
  const prompts = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url) !== 'https://api.deepseek.com/chat/completions') return real(url, init)
    const body = JSON.parse(init.body)
    prompts.push(body)
    const data = await reply(JSON.parse(body.messages.at(-1).content), body, init.signal)
    if (data instanceof Response) return data
    const frame = {
      id: 'fixture-request-' + prompts.length,
      choices: [{ delta: { content: JSON.stringify(data) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1000, completion_tokens: 222 },
    }
    return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n')
  })
  return prompts
}
