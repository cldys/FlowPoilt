import { registry, templateNames, type WorkflowDocument } from '@flowpilot/contracts'

export const explainInstruction =
  '请只解释当前画布，按业务概述、触发条件、执行步骤、分支逻辑、最终结果和注意事项分段。' +
  '提到具体节点时附上画布中的节点编号（id）。说明金额边界、限领和时间条件。遇到未连接的路径请指出缺口，不推测后续动作。'

function pick<T>(items: T[]) {
  return items[Math.floor(Math.random() * items.length)]!
}

// Each example supplies explicit evidence for the trigger, timing, rewards and messages.
const examples = [
  [
    templateNames.welcome,
    () =>
      `用户注册后发放一张 20 元券，活动期间每人限领一次。等待 ${pick([24, 48, 72])} 小时后查询自注册以来的支付订单。有支付订单则赠送 100 积分，否则生成用券提醒文案并发送一条短信。`,
  ],
  [
    templateNames.reward,
    () =>
      `订单支付成功后查询会员身份。会员单笔实付满 ${pick([100, 150, 200])} 元，发放一张 20 元券，活动期间每人限领一次。其他情况直接结束。`,
  ],
  [
    templateNames.levels,
    () =>
      `手动触发，查询会员身份和等级。非会员直接结束。5 级及以上会员发放一张 ${pick([80, 100, 120])} 元券，3 至 4 级会员发放一张 50 元券，其余会员发放一张 10 元券。各档互斥，活动期间每人限领一次。`,
  ],
  [
    templateNames.recall,
    () =>
      `手动触发，查询用户信息。仅对未登录超过 ${pick([30, 45, 60])} 天的用户，按最近 90 天支付订单数分为高频、一般、低频三类，生成回访文案并发送一条短信。等待 7 天后重新查询用户，未登录天数不超过 7 天则记录召回成功，否则记录未召回。`,
  ],
  [
    templateNames.bundle,
    () =>
      `手动触发，发放一张 20 元券，活动期间每人限领一次。仅发券成功时赠送 ${pick([50, 100, 200])} 积分并发送一条到账短信，否则直接结束。`,
  ],
] as const

export function randomInstruction(previous?: string) {
  const [name, rules] = pick(examples.filter(([title]) => !previous?.includes(title)))
  return '请在空白画布创建「' + name + '」示例流程。' + rules()
}

export function ExplanationNodes({
  document,
  locate,
}: {
  document: WorkflowDocument
  locate: (id: string) => void
}) {
  const { nodes } = document.definition
  return (
    <details className="proposalSteps">
      <summary>定位流程节点 · {nodes.length} 个</summary>
      <ul>
        {nodes.map((node) => (
          <li key={node.id}>
            <button type="button" onClick={() => locate(node.id)}>
              {registry[node.type].label} · {node.id} ↗
            </button>
          </li>
        ))}
      </ul>
    </details>
  )
}
