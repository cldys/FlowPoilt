import type { DataSource, EntityManager } from 'typeorm'
import type { WorkflowDefinition, WorkflowNode } from '@flowpilot/contracts'
import {
  compileWorkflow,
  EngineError,
  type Outputs,
  type Values,
} from '@flowpilot/workflow-engine'
import { actionKey, applyAction, queryCustomer, type Identity } from './ledger'

type Run = Identity & {
  version: number
  node_id: string
  definition: WorkflowDefinition
  outputs: Outputs
  attempt: number
  resumed: boolean
  now: Date
}
type Response = { output: Values; outcome?: string; wake?: Date }
class RetryableFailure extends Error {}
async function perform(tx: EntityManager, run: Run, node: WorkflowNode): Promise<Response> {
  const { event } = run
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
      return { output: await queryCustomer(tx, run, node) }
    case 'coupon':
    case 'points':
    case 'sms': {
      const fault = run.resumed ? undefined : event.fault
      if (
        node.type === 'points' &&
        (fault === 'points-down' || (fault === 'points-timeout' && run.attempt === 0))
      )
        throw new RetryableFailure('模拟积分服务超时，尚未入账')
      const receipt = await applyAction(tx, run, node)
      // A lost response still commits the receipt alongside the retry schedule.
      if (node.type === 'coupon' && fault === 'coupon-response-lost' && run.attempt === 0)
        throw new RetryableFailure('模拟券服务响应丢失')
      return {
        output: node.type === 'coupon' ? { issued: receipt.outcome === '已发放' } : {},
        outcome: receipt.outcome,
      }
    }
    case 'delay':
    case 'until': {
      const ms =
        node.type === 'delay'
          ? run.now.getTime() +
            node.config.duration *
              { seconds: 1000, minutes: 60000, hours: 3600000, days: 86400000 }[
                node.config.unit
              ]
          : Date.parse(node.config.at)
      if (!Number.isFinite(new Date(ms).getTime()))
        throw new EngineError([
          { nodeId: node.id, field: 'duration', message: '等待时间超出范围' },
        ])
      return { output: {}, wake: ms > run.now.getTime() ? new Date(ms) : undefined }
    }
    case 'copy':
      return {
        output: { text: '您有一张优惠券待使用。'.slice(0, node.config.maxLength) },
        outcome: '预置文案',
      }
    case 'classify':
      return { output: { category: node.config.categories[0]! }, outcome: '预置分类' }
    default:
      throw new Error('内部节点不能调用服务')
  }
}

type RecordStep = {
  status: 'READY' | 'SUCCEEDED' | 'WAITING' | 'FAILED' | 'RETRYING'
  node: WorkflowNode
  variables: Values
  port?: string | null
  next?: string | null
  output?: Values
  outcome?: string
  reason?: string
  wake?: Date
}
async function record(tx: EntityManager, run: Run, x: RecordStep) {
  const key = ['points', 'coupon', 'sms'].includes(x.node.type) ? actionKey(run, x.node) : null
  const failed = x.status === 'FAILED' || x.status === 'RETRYING'
  const output = x.output && { ...x.output, ...(x.outcome ? { outcome: x.outcome } : {}) }
  if (output) run.outputs[x.node.id] = output
  const seq = run.version + 1
  const wake = x.wake ?? (x.status === 'READY' ? run.now : null)
  const input = { config: x.node.config, variables: x.variables }
  await tx.query(
    `INSERT INTO node_executions(execution_id,version,node_id,node_type,attempt,status,input,output,port,next_node,action_key,error)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      run.id,
      seq,
      x.node.id,
      x.node.type,
      run.attempt + 1,
      failed ? x.status : 'SUCCEEDED',
      input,
      output,
      x.port,
      x.next,
      key,
      failed ? x.reason : null,
    ],
  )
  await tx.query(
    `UPDATE executions SET version=$2,status=$3,outputs=$4,node_id=$5,available_at=$6,updated_at=clock_timestamp(),
 reason=$7,attempt=$8 WHERE id=$1`,
    [
      run.id,
      seq,
      x.status,
      run.outputs,
      failed ? x.node.id : x.next,
      wake,
      x.reason,
      failed ? run.attempt + 1 : 0,
    ],
  )
  await tx.query(
    'INSERT INTO execution_events(execution_id,seq,kind,payload) VALUES($1,$2,$3,$4)',
    [
      run.id,
      seq,
      x.status,
      {
        nodeId: x.node.id,
        nodeType: x.node.type,
        port: x.port,
        next: x.next,
        attempt: run.attempt + 1,
        outcome: x.outcome,
        reason: x.reason,
        wake: x.wake,
      },
    ],
  )
}

// One locked transition per job. Old deliveries cannot consume a later step.
export async function advanceExecution(db: DataSource, id: string, version: number) {
  return db.transaction(async (tx) => {
    const [run]: Run[] = await tx.query(
      `SELECT e.*,v.definition,now() AS now,EXISTS(SELECT 1 FROM execution_events evt WHERE evt.execution_id=e.id AND evt.kind='RESUMED') AS resumed
      FROM executions e JOIN workflow_versions v
    ON v.workflow_id=e.workflow_id AND v.revision=e.revision
    WHERE e.id=$1 AND e.version=$2 AND e.status IN ('READY','WAITING','RETRYING') AND e.available_at<=now() FOR UPDATE OF e`,
      [id, version],
    )
    if (!run) return false
    const graph = compileWorkflow(run.definition)
    const nodeId = run.node_id
    let input: Pick<RecordStep, 'node' | 'variables'> = {
      node: run.definition.nodes.find((n) => n.id === nodeId)!,
      variables: {},
    }
    try {
      let result = graph.step(nodeId, run.outputs)
      input = { node: result.node, variables: result.variables }
      let response: Response | undefined
      if (result.status === 'request') {
        response = await perform(tx, run, result.node)
        result = graph.step(nodeId, run.outputs, { nodeId, output: response.output })
      }
      if (result.status === 'request') throw new Error('节点未完成')
      let reason: string | undefined
      if (result.status === 'end') {
        const parent = run.definition.edges.find((e) => e.target === nodeId)
        const previous = parent && run.outputs[parent.source]
        reason = previous?.issued === false ? String(previous.outcome) : result.reason
      }
      await record(tx, run, {
        status: reason ? 'SUCCEEDED' : response?.wake ? 'WAITING' : 'READY',
        node: result.node,
        variables: result.variables,
        output: result.output,
        port: result.port,
        next: result.nextNodeId,
        reason,
        wake: response?.wake,
        outcome: response?.outcome,
      })
    } catch (error) {
      if (!(error instanceof EngineError) && !(error instanceof RetryableFailure)) throw error
      const retry = error instanceof RetryableFailure && run.attempt < 2
      await record(tx, run, {
        ...input,
        status: retry ? 'RETRYING' : 'FAILED',
        wake: retry ? new Date(run.now.getTime() + 1000 * 2 ** run.attempt) : undefined,
        reason: error.message,
      })
    }
    return true
  })
}
