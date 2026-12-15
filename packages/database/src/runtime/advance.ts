import type { DataSource, EntityManager } from 'typeorm'
import { recordCall, type Gateway } from '../model'
import { nodeFacts, executeAiNode, frequency, NodeModelError } from './ai'
import type { AiCall, WorkflowDefinition, WorkflowNode } from '@flowpilot/contracts'
import {
  compileWorkflow,
  performRequest,
  endReason,
  type ServiceReply,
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
  modelCall?: AiCall
}
class RetryableFailure extends Error {}
function perform(
  tx: EntityManager,
  run: Run,
  node: WorkflowNode,
  variables: Values,
  gateway?: Gateway,
) {
  const facts = nodeFacts(run.definition, run.outputs, variables)
  return performRequest(node, run.event, {
    ai: gateway
      ? (n) =>
          executeAiNode(gateway, n, facts, run.attempt + 1, async (call) => {
            run.modelCall = call
            await recordCall(tx, run.owner_id, { executionId: run.id, nodeId: n.id }, call)
          })
      : undefined,
    category: (categories) => frequency(categories, facts.count) ?? categories[0]!,
    couponIssued: facts.issued,
    now: () => run.now.getTime(),
    query: (n) => queryCustomer(tx, run, n),
    action: async (n) => {
      const fault = run.resumed ? undefined : run.event.fault
      if (
        n.type === 'points' &&
        (fault === 'points-down' || (fault === 'points-timeout' && run.attempt === 0))
      )
        throw new RetryableFailure('模拟积分服务超时，尚未入账')
      const receipt = await applyAction(tx, run, n)
      // A lost response still commits the receipt alongside the retry schedule.
      if (n.type === 'coupon' && fault === 'coupon-response-lost' && run.attempt === 0)
        throw new RetryableFailure('模拟券服务响应丢失')
      return receipt.outcome
    },
  })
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
  const input = {
    config: x.node.config,
    variables: x.variables,
    ...(run.modelCall ? { modelCall: run.modelCall } : {}),
  }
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
export async function advanceExecution(
  db: DataSource,
  id: string,
  version: number,
  gateway?: Gateway,
) {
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
      let response: ServiceReply | undefined
      if (result.status === 'request') {
        response = await perform(tx, run, result.node, result.variables, gateway)
        result = graph.step(nodeId, run.outputs, { nodeId, output: response.output })
      }
      if (result.status === 'request') throw new Error('节点未完成')
      const reason =
        result.status === 'end'
          ? endReason(run.definition, run.outputs, nodeId, result.reason)
          : undefined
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
      const canRetry = error instanceof RetryableFailure || error instanceof NodeModelError
      if (!(error instanceof EngineError) && !canRetry) throw error
      const retry = canRetry && run.attempt < 2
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
