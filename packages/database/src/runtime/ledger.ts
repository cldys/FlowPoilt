import type { EntityManager } from 'typeorm'
import type { RuntimeEvent, WorkflowNode } from '@flowpilot/contracts'
import type { Values } from '@flowpilot/workflow-engine'

export type Identity = { id: string; owner_id: string; event: RuntimeEvent; created_at: Date }
export const actionKey = (run: Identity, node: WorkflowNode) => run.id + '/' + node.id
type Action = Extract<WorkflowNode, { type: 'coupon' | 'points' | 'sms' }>
export type Receipt = { outcome: string; action_key: string }
export async function applyAction(
  tx: EntityManager,
  run: Identity,
  node: Action,
): Promise<Receipt> {
  const { id, owner_id: owner, event } = run
  const { workflowId, userId } = event
  // Serialize requests for one execution, including retries after the provider committed.
  await tx.query('SELECT id FROM executions WHERE id=$1 FOR UPDATE', [id])
  const [existing] = await tx.query(
    'SELECT outcome,action_key FROM demo_actions WHERE execution_id=$1 AND node_id=$2',
    [id, node.id],
  )
  if (existing) return existing
  let outcome: string,
    template: string | undefined,
    limitKey: string | undefined,
    amount: number | undefined,
    message: string | undefined
  if (node.type === 'coupon') {
    template = node.config.template
    amount = node.config.amountFen
    const { limit } = node.config
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(
      new Date(event.occurredAt ?? run.created_at),
    )
    limitKey =
      limit === 'campaign'
        ? 'campaign'
        : limit === 'day'
          ? 'day/' + day
          : 'order/' + (event.type === 'order.paid' ? event.orderId : event.eventId)
    await tx.query(
      'INSERT INTO demo_inventory(workflow_id,template,remaining) VALUES($1,$2,10) ON CONFLICT DO NOTHING',
      [workflowId, template],
    )
    const [stock] = await tx.query(
      'SELECT remaining FROM demo_inventory WHERE workflow_id=$1 AND template=$2 FOR UPDATE',
      [workflowId, template],
    )
    const [prior] = await tx.query(
      `SELECT 1 FROM demo_actions WHERE workflow_id=$1 AND user_id=$2 AND template=$3 AND limit_key=$4
     AND kind='coupon' AND outcome='已发放'`,
      [workflowId, userId, template, limitKey],
    )
    if (prior) outcome = '已领取'
    else if (!stock.remaining) outcome = '库存不足'
    else {
      await tx.query(
        'UPDATE demo_inventory SET remaining=remaining-1 WHERE workflow_id=$1 AND template=$2',
        [workflowId, template],
      )
      outcome = '已发放'
    }
  } else if (node.type === 'points') {
    amount = node.config.points
    await tx.query(
      'UPDATE demo_customers SET points=points+$3 WHERE owner_id=$1 AND user_id=$2',
      [owner, userId, amount],
    )
    outcome = '已入账'
  } else {
    message = node.config.message
    outcome = '已模拟发送'
  }
  const [receipt] = await tx.query(
    `INSERT INTO demo_actions(execution_id,node_id,action_key,workflow_id,user_id,kind,template,limit_key,amount,message,outcome)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING action_key,outcome`,
    [
      id,
      node.id,
      actionKey(run, node),
      workflowId,
      userId,
      node.type,
      template,
      limitKey,
      amount,
      message,
      outcome,
    ],
  )
  return receipt
}
export async function queryCustomer(
  tx: EntityManager,
  run: Identity,
  node: Extract<WorkflowNode, { type: 'user' | 'orders' }>,
): Promise<Values> {
  const {
    owner_id: owner,
    event: { userId },
  } = run
  if (node.type === 'user') {
    const [profile] = await tx.query(
      `SELECT name,is_member AS "isMember",level,
   greatest(0,extract(epoch FROM now()-last_login)/86400)::float8 AS "inactiveDays",
   (SELECT coalesce(sum(paid_amount_fen),0)::float8 FROM demo_orders WHERE owner_id=$1 AND user_id=$2 AND paid_at<=now()) AS "totalFen"
   FROM demo_customers WHERE owner_id=$1 AND user_id=$2`,
      [owner, userId],
    )
    return profile
  }
  const [{ count }] = await tx.query(
    `SELECT count(*)::int AS count FROM demo_orders o JOIN demo_customers c USING(owner_id,user_id)
 WHERE owner_id=$1 AND user_id=$2 AND paid_at<=now() AND paid_at>=CASE $3 WHEN 'sinceRegistration' THEN c.registered_at
 WHEN 'last30days' THEN now()-interval '30 days' ELSE '-infinity'::timestamptz END`,
    [owner, userId, node.config.period],
  )
  return { hasPaid: count > 0, count }
}
