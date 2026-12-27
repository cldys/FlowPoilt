import { isDeepStrictEqual } from 'node:util'
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import {
  workflowDocument,
  proposalCommand,
  decideProposal,
  type AiInput,
  type Comparison,
  type WorkflowDocument,
} from '@flowpilot/contracts'
import type { DataSource } from 'typeorm'
import type { Proposal } from '@flowpilot/contracts'
import { createGraphProposal } from './copilot-graph'
import { configProposal } from './config-proposal'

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
export async function decide(db: DataSource, owner: string, id: string, body: unknown) {
  const parsed = decideProposal.safeParse(body)
  if (!parsed.success) throw new BadRequestException()
  const command = parsed.data
  return db.transaction(async (tx) => {
    const [row] = await tx.query(
      `SELECT m.proposal,m.decision,w.revision FROM ai_messages m JOIN ai_sessions s ON m.session_id=s.id JOIN workflows w ON s.workflow_id=w.id WHERE m.id=$1 AND s.owner_id=$2 AND w.owner_id=$2 AND m.status='completed' AND m.proposal IS NOT NULL
       AND m.source IN ('model','review')
       AND EXISTS (SELECT 1 FROM ai_calls c WHERE c.message_id=m.id AND c.owner_id=$2 AND c.status='completed')
       FOR UPDATE OF m,w`,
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
