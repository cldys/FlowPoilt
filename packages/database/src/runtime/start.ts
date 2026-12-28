import type { DataSource, EntityManager } from 'typeorm'
import type { RuntimeEvent, PublishedEvent, DemoOrder } from '@flowpilot/contracts'
import { compileWorkflow } from '@flowpilot/workflow-engine'

export class RuntimeInputError extends Error {}
export async function recordOrder(tx: EntityManager, owner: string, o: DemoOrder, at: Date) {
  const rows = await tx.query(
    `INSERT INTO demo_orders(owner_id,order_id,user_id,paid_amount_fen,paid_at)
 SELECT owner_id,$2,user_id,$4,$5 FROM demo_customers WHERE owner_id=$1 AND user_id=$3
 ON CONFLICT(owner_id,order_id) DO UPDATE SET order_id=excluded.order_id
 WHERE demo_orders.user_id=excluded.user_id AND demo_orders.paid_amount_fen=excluded.paid_amount_fen RETURNING order_id`,
    [owner, o.orderId, o.userId, o.paidAmountFen, at],
  )
  if (!rows.length) throw new RuntimeInputError('订单内容冲突或模拟用户不存在')
}

export async function startExecution(
  db: DataSource,
  owner: string,
  input: RuntimeEvent | PublishedEvent,
) {
  return db.transaction(async (tx) => {
    const { workflowId, userId, eventId } = input
    const published = !('revision' in input)
    let revision: number
    if (published) {
      // Lock against publication until this instance and its initial outbox entry commit.
      const [pointer] = await tx.query(
        'SELECT published_revision FROM active_workflows WHERE owner_id=$1 AND id=$2 FOR SHARE',
        [owner, workflowId],
      )
      if (!pointer) return null
      if (!pointer.published_revision) throw new RuntimeInputError('该活动尚未发布')
      const [prior] = await tx.query(
        'SELECT published_revision FROM executions WHERE workflow_id=$1 AND event_id=$2',
        [workflowId, eventId],
      )
      revision = prior?.published_revision ?? pointer.published_revision
    } else revision = input.revision
    const event: RuntimeEvent = { ...input, revision }
    const [snapshot] = await tx.query(
      `SELECT v.definition FROM workflow_versions v JOIN active_workflows w ON w.id=v.workflow_id
   WHERE w.owner_id=$1 AND w.id=$2 AND v.revision=$3 FOR SHARE OF w`,
      [owner, workflowId, revision],
    )
    if (!snapshot) return null
    const graph = compileWorkflow(snapshot.definition)
    const trigger = { 'user.registered': 'register', 'order.paid': 'paid', manual: 'manual' }[
      event.type
    ]
    if (graph.trigger !== trigger) throw new RuntimeInputError('事件与流程入口不匹配')
    const [customer] = await tx.query(
      'SELECT 1 FROM demo_customers WHERE owner_id=$1 AND user_id=$2',
      [owner, userId],
    )
    if (!customer) throw new RuntimeInputError('模拟用户不存在')
    const [run] = await tx.query(
      `INSERT INTO executions(owner_id,workflow_id,revision,event_id,event,user_id,node_id,published_revision)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8)
   ON CONFLICT(workflow_id,event_id) DO UPDATE SET received=executions.received+1
    WHERE (executions.published_revision IS NULL)=(excluded.published_revision IS NULL)
      AND (executions.event-'revision')=(excluded.event-'revision')
   RETURNING id,status,revision,received`,
      [
        owner,
        workflowId,
        revision,
        eventId,
        event,
        userId,
        graph.entry,
        published ? revision : null,
      ],
    )
    if (!run) throw new RuntimeInputError('该事件编号已用于其他内容')
    if (run.received === 1) {
      if (event.type === 'order.paid')
        await recordOrder(
          tx,
          owner,
          event,
          event.occurredAt ? new Date(event.occurredAt) : new Date(),
        )
      await tx.query(
        "INSERT INTO execution_events(execution_id,seq,kind,payload) VALUES($1,0,'STARTED',$2)",
        [run.id, { revision, eventId, userId, nodeId: graph.entry }],
      )
      await tx.query(
        "INSERT INTO audit_events(actor_id,action,resource_type,resource_id) VALUES($1,$3,'execution',$2)",
        [owner, run.id, published ? 'execution.published' : 'execution.started'],
      )
    }
    return {
      id: run.id as string,
      status: run.status as string,
      revision: run.revision as number,
      duplicate: run.received > 1,
    }
  })
}
