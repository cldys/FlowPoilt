import {
  template,
  createNode,
  workflowDocument,
  type ScenarioSeed,
  type ScenarioCard,
  type ScenarioCode,
  simulationExample,
} from '@flowpilot/contracts'
import { simulationExamples } from '../examples'
import { targets } from '../proposals'

const cards: ScenarioCard[] = [
  {
    code: 'S01',
    version: 1,
    title: '新用户注册转化',
    goal: '注册领券后等待 72 小时，再根据支付记录决定赠分或提醒。',
    data: '2 名新人 · 第 48 小时仅 U02 支付',
    result: '各领 20 元券，U02 得 100 分，U03 仅收到一条提醒。',
    steps: ['注册并发券', '第 48 小时支付', '到期前 1 秒', '到期重新查单'],
  },
  {
    code: 'S02',
    version: 1,
    title: '会员分层营销',
    goal: '手动触发四个等级的会员，检查两处分支的边界。',
    data: 'LV2、LV3、LV4、LV5 各一人',
    result: '按等级各领一张券，依次为 10、50、50、100 元。',
    steps: ['选择会员并发券'],
  },
  {
    code: 'S03',
    version: 1,
    title: '消费满额奖励',
    goal: '会员单笔实付满 100 元领 20 元券，活动期间每人限领一次。',
    data: '5 笔订单 · U04 跨日再次支付',
    result: '仅 O03、O04 各发一张券，库存剩余 8 张。',
    steps: ['非会员', '差一分钱', '刚好满额', '多一分钱', '跨日再购'],
  },
  {
    code: 'S04',
    version: 1,
    title: '沉睡用户召回',
    goal: '仅触达超过 30 天未登录的用户，第 7 天检查召回结果。',
    data: '3 名会员 · 第 2 天仅 U03 登录',
    result: 'U02 不触达，U03 召回成功，U04 未召回，全程不发券。',
    steps: ['分群并模拟发送', '第 2 天登录', '第 7 天复查'],
  },
  {
    code: 'S05',
    version: 1,
    title: 'AI 智能纠错',
    goal: '会员单笔实付满 100 元领 20 元券，活动期间每人限领一次。',
    data: '5 笔订单 · 2 处预埋错误',
    result: '找出漏发和多发的订单，修正两处配置后复测 5 笔全对。',
    steps: ['运行五笔订单', '定位偏差并修正副本', '用原始订单复测'],
  },
  {
    code: 'S06',
    version: 1,
    title: '异常执行与恢复',
    goal: '依次发券、赠送积分并通知，检查重试是否会重复发放。',
    data: '1 名会员 · 3 个串行动作',
    result: '最终只发一张券、入账 100 分、发送一条通知。',
    steps: ['发券并模拟积分超时', '恢复积分并发送通知'],
  },
]
export const catalogue = cards
export function seedFor(code: ScenarioCode): ScenarioSeed {
  const card = cards.find((c) => c.code === code)!
  const [reward, welcome, levels, recall] = simulationExamples()
  if (code === 'S01') return { card, original: template('welcome'), sample: welcome! }
  if (code === 'S02') return { card, original: template('levels'), sample: levels! }
  if (code === 'S04') return { card, original: template('recall'), sample: recall! }
  if (code === 'S06') {
    const nodes = (['manual', 'coupon', 'points', 'sms', 'end'] as const).map((t) =>
      createNode(t),
    )
    const original = workflowDocument.parse({
      definition: {
        schemaVersion: 1,
        nodes,
        edges: nodes
          .slice(1)
          .map((n, i) => ({ source: nodes[i]!.id, target: n.id, sourcePort: 'next' })),
      },
      layout: Object.fromEntries(nodes.map((n, i) => [n.id, { x: 0, y: i * 120 }])),
    })
    const example = levels!
    const sample = simulationExample.parse({
      name: card.title,
      initialState: { ...example.initialState, users: example.initialState.users.slice(0, 1) },
      events: example.events.slice(0, 1),
      expected: [
        { ...example.expected![0], couponsFen: [2000], points: 100, pointEntries: 1, sms: 1 },
      ],
    })
    return { card, original, sample }
  }
  const original = template('reward')
  if (code === 'S05') {
    const { amount, coupon } = targets(original)
    amount!.rule.operator = 'gt'
    coupon!.config.limit = 'day'
  }
  return { card, original, sample: reward! }
}
