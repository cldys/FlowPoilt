import { isDeepStrictEqual } from 'node:util'
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import {
  workflowDocument,
  template,
  proposalCommand,
  decideProposal,
  type AiInput,
  type Command,
  type Comparison,
  type WorkflowDocument,
} from '@flowpilot/contracts'
import type { DataSource } from 'typeorm'
import type { Proposal } from '@flowpilot/contracts'
import { createGraphProposal } from './copilot-graph'
import { checkedPatch, configProposal } from './config-proposal'
export { checkedPatch }
function fen(raw: string) {
  return Math.round(Number(raw) * 100)
}
const price = (value: number) => '¥' + value / 100
export function intent(instruction: string, empty: boolean): Command | undefined {
  const s = instruction.replace(/\s/g, '')
  if (empty) {
    const threshold = s.match(/(?:满|达到|≥)(\d+(?:\.\d{1,2})?)元/)
    const coupon = s.match(/(\d+(?:\.\d{1,2})?)元(?:优惠)?券/)
    if (
      threshold &&
      coupon &&
      /会员/.test(s) &&
      /实付/.test(s) &&
      /活动期间|活动期内|整个活动/.test(s) &&
      /每人/.test(s) &&
      /一次|1次/.test(s) &&
      !/(每天|每日|非会员|不满\d|每单|多次)/.test(s)
    )
      return { kind: 'reward', thresholdFen: fen(threshold[1]!), couponFen: fen(coupon[1]!) }
    return
  }
  const value = s.match(
    /(?:改为|调到|改成|调整为|设为|改到|改至|调为|提高到|降到)(\d+(?:\.\d{1,2})?)元/,
  )
  if (!value) return
  if (/门槛|实付|满额|金额|\d元改/.test(s) && !/(面额|券额)/.test(s))
    return { kind: 'threshold', thresholdFen: fen(value[1]!) }
  if (/面额|券额/.test(s) && !/(门槛|实付)/.test(s))
    return { kind: 'face', couponFen: fen(value[1]!) }
}

export function targets(doc: WorkflowDocument) {
  const amounts: { nodeId: string; rule: Comparison }[] = []
  for (const node of doc.definition.nodes)
    if (node.type === 'condition')
      for (const rule of node.config.when.rules)
        if ('field' in rule && rule.field.endsWith('.paidAmountFen'))
          amounts.push({ nodeId: node.id, rule })
  const coupons = doc.definition.nodes.filter((n) => n.type === 'coupon')
  return {
    amount: amounts.length === 1 ? amounts[0] : undefined,
    coupon: coupons.length === 1 ? coupons[0] : undefined,
  }
}
export function propose(input: AiInput, raw: unknown) {
  const parsed = proposalCommand.safeParse(raw)
  if (!parsed.success) throw new BadRequestException('提案格式或字段无效，请重新生成。')
  const { edit } = parsed.data
  if (edit.kind === 'create') return createGraphProposal(input, edit.definition)
  if (edit.kind === 'configure') return configProposal(input, edit.updates)
  // Older model tools used a single unnamed coupon or payment condition.
  if (input.source === 'model' && edit.kind !== 'reward') {
    const { amount, coupon } = targets(input.document)
    if (edit.kind === 'face' && coupon)
      return configProposal(input, [
        { nodeId: coupon.id, field: 'amountFen', value: edit.couponFen, reason: '调整券面额' },
      ])
    if (edit.kind === 'threshold' && amount) {
      const node = input.document.definition.nodes.find((n) => n.id === amount.nodeId)
      if (node?.type === 'condition')
        return configProposal(input, [
          {
            nodeId: node.id,
            field: 'when.rules.' + node.config.when.rules.indexOf(amount.rule) + '.value',
            value: edit.thresholdFen,
            reason: '调整实付门槛',
          },
        ])
    }
    throw new BadRequestException('无法唯一定位修改目标，请指定节点。')
  }
  const expected = intent(input.instruction, !input.document.definition.nodes.length)
  if (!isDeepStrictEqual(expected, edit))
    throw new BadRequestException('编辑范围不匹配，请明确要调整的节点和数值。')
  const create = edit.kind === 'reward'
  const after = create ? template('reward') : structuredClone(input.document)
  const { amount, coupon } = targets(after)
  const changes: Proposal['changes'] = []
  if (create)
    changes.push({
      nodeId: 'paid',
      label: '触发与分支',
      from: '空白',
      to: '支付后查询会员，仅达标会员发券，否则结束',
    })
  if ('thresholdFen' in edit) {
    if (!amount) throw new BadRequestException('无法唯一定位实付条件，请指定节点。')
    changes.push({
      nodeId: amount.nodeId,
      label: '实付门槛',
      from: create ? '—' : price(Number(amount.rule.value)),
      to: (create ? '≥ ' : '') + price(edit.thresholdFen),
    })
    amount.rule.value = edit.thresholdFen
  }
  if ('couponFen' in edit) {
    if (!coupon) throw new BadRequestException('无法唯一定位发券节点，请指定节点。')
    changes.push({
      nodeId: coupon.id,
      label: '券面额',
      from: create ? '—' : price(coupon.config.amountFen),
      to: price(edit.couponFen),
    })
    coupon.config.amountFen = edit.couponFen
    if (create)
      changes.push({ nodeId: coupon.id, label: '限领', from: '—', to: '活动期间每人一次' })
  }
  return checkedPatch(input, after, changes)
}
export async function decide(db: DataSource, owner: string, id: string, body: unknown) {
  const parsed = decideProposal.safeParse(body)
  if (!parsed.success) throw new BadRequestException()
  const command = parsed.data
  return db.transaction(async (tx) => {
    const [row] = await tx.query(
      `SELECT m.proposal,m.decision,w.revision FROM ai_messages m JOIN ai_sessions s ON m.session_id=s.id JOIN workflows w ON s.workflow_id=w.id WHERE m.id=$1 AND s.owner_id=$2 AND w.owner_id=$2 AND m.status='completed' AND m.proposal IS NOT NULL FOR UPDATE OF m,w`,
      [id, owner],
    )
    if (!row) throw new NotFoundException()
    if (row.decision) throw new ConflictException()
    const patch: Proposal = row.proposal
    if (
      command.decision === 'apply' &&
      (row.revision !== patch.revision ||
        command.revision !== patch.revision ||
        !isDeepStrictEqual(command.document, patch.before))
    )
      throw new ConflictException('画布已变化')
    await tx.query('UPDATE ai_messages SET decision=$2 WHERE id=$1', [id, command.decision])
    await tx.query(
      "INSERT INTO audit_events(actor_id,action,resource_type,resource_id) VALUES($1,$2,'ai_message',$3)",
      [owner, 'ai.' + command.decision, id],
    )
    return command.decision === 'apply'
      ? { document: workflowDocument.parse(patch.after) }
      : { rejected: true }
  })
}
