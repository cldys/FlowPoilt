import { Fragment } from 'react'
import {
  registry,
  upstream,
  type Port,
  type Proposal,
  type WorkflowDefinition,
  type WorkflowNode,
} from '@flowpilot/contracts'
import { describe, limits, portLabel } from './model'
import { conditionField, conditionText } from './condition-text'
import './proposal.css'

type Props = {
  patch: Proposal
  locate?: (nodeId: string) => void
}

function detail(node: WorkflowNode, graph: WorkflowDefinition) {
  switch (node.type) {
    case 'condition':
      return conditionText(node, graph)
    case 'coupon':
      return node.config.template + ' · ' + describe(node)
    case 'copy':
      return node.config.prompt + ' · 最多 ' + node.config.maxLength + ' 字'
    case 'classify':
      return node.config.prompt + ' · ' + describe(node)
    default:
      return describe(node)
  }
}

function action(node: WorkflowNode) {
  switch (node.type) {
    case 'coupon':
      return (
        '发放 ' +
        node.config.amountFen / 100 +
        ' 元' +
        node.config.template +
        ' · ' +
        limits[node.config.limit]
      )
    case 'points':
    case 'delay':
      return describe(node)
    case 'orders':
      return '查询订单（' + describe(node) + '）'
    case 'until':
      return '等待至 ' + describe(node)
    default:
      return registry[node.type].label
  }
}

// Only validated trees reach the proposal card. Number the steps by following
// the declared ports (yes before no), independent of the model's array order.
function orderedSteps(graph: WorkflowDefinition) {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const links = new Map(
    graph.edges.map((edge) => [edge.source + '.' + edge.sourcePort, byId.get(edge.target)!]),
  )
  const target = (node: WorkflowNode, port: Port) => links.get(node.id + '.' + port)!
  const trigger = graph.nodes.find((node) => registry[node.type].group === '触发')!
  const nodes: WorkflowNode[] = []
  function visit(node: WorkflowNode) {
    nodes.push(node)
    for (const port of registry[node.type].ports) visit(target(node, port))
  }
  visit(trigger)
  return { trigger, nodes, target }
}

function BusinessRules({
  graph,
  steps,
}: {
  graph: WorkflowDefinition
  steps: ReturnType<typeof orderedSteps>
}) {
  const { trigger, nodes, target } = steps
  const conditions = nodes.filter((node) => node.type === 'condition')
  // Only collapse consecutive checks if every negative branch ends immediately.
  let next = target(trigger, 'next')
  if (next.type === 'user') next = target(next, 'next')
  while (next.type === 'condition' && target(next, 'no').type === 'end')
    next = target(next, 'yes')
  if (conditions.length && next.type === 'coupon' && target(next, 'next').type === 'end') {
    const { amountFen, template, limit } = next.config
    return (
      <>
        <dt>参与条件</dt>
        <dd>
          {conditions.length > 1 && <span className="allRequired">全部满足</span>}
          {conditions.map((node) => (
            <span key={node.id}>{conditionText(node, graph)}</span>
          ))}
        </dd>
        <dt>发放权益</dt>
        <dd>
          <strong>{amountFen / 100} 元</strong> {template} × 1
        </dd>
        <dt>领取限制</dt>
        <dd>{limits[limit]}</dd>
        <dt>未满足时</dt>
        <dd>结束流程，不发券</dd>
      </>
    )
  }

  function path(parent: WorkflowNode, port: Port) {
    let node = target(parent, port)
    const steps: string[] = []
    while (node.type !== 'condition' && node.type !== 'end') {
      steps.push(action(node))
      node = target(node, 'next')
    }
    if (node.type === 'condition' && conditions.length > 1)
      steps.push('进入判断 ' + (conditions.indexOf(node) + 1))
    if (node.type === 'end' && !steps.length) return '流程结束'
    return steps.join(' → ')
  }
  const initial = path(trigger, 'next')
  return (
    <>
      {initial && (
        <>
          <dt>执行步骤</dt>
          <dd>{initial}</dd>
        </>
      )}
      {conditions.map((node, index) => (
        <Fragment key={node.id}>
          <dt>{conditions.length > 1 ? '判断 ' + (index + 1) : '判断条件'}</dt>
          <dd>{conditionText(node, graph)}</dd>
          <dt>满足时</dt>
          <dd>{path(node, 'yes')}</dd>
          <dt>不满足时</dt>
          <dd>{path(node, 'no')}</dd>
        </Fragment>
      ))}
    </>
  )
}

function NewWorkflow({
  graph,
  locate,
}: {
  graph: WorkflowDefinition
  locate: Props['locate']
}) {
  const steps = orderedSteps(graph)
  const { nodes, target, trigger } = steps
  return (
    <>
      <dl className="proposalRules">
        <dt>触发时机</dt>
        <dd>{registry[trigger.type].label}</dd>
        <BusinessRules graph={graph} steps={steps} />
      </dl>
      <details className="proposalSteps">
        <summary>
          流程明细 · {nodes.length} 个节点 · {graph.edges.length} 条连线
        </summary>
        <ol>
          {nodes.map((node) => (
            <li key={node.id}>
              {locate ? (
                <button onClick={() => locate(node.id)} title={'定位节点 · ' + node.id}>
                  {registry[node.type].label} ↗
                </button>
              ) : (
                <strong>{registry[node.type].label}</strong>
              )}
              <span>{detail(node, graph)}</span>
              <small>
                {registry[node.type].ports
                  .map(
                    (port) =>
                      portLabel[port] +
                      ' → 第 ' +
                      (nodes.indexOf(target(node, port)) + 1) +
                      ' 步',
                  )
                  .join(' · ')}
              </small>
            </li>
          ))}
        </ol>
      </details>
    </>
  )
}

export function ProposalSummary({ patch, locate }: Props) {
  if (!patch.before.definition.nodes.length)
    return <NewWorkflow graph={patch.after.definition} locate={locate} />
  const { nodes } = orderedSteps(patch.after.definition)
  function title(id: string, label: string) {
    if (label.endsWith('判断字段')) return distinguish(id, '判断字段')
    if (label.endsWith('券面额')) return distinguish(id, '券面额')
    if (label.endsWith('实付金额 条件值')) {
      const node = nodes.find((n) => n.id === id)
      if (
        node?.type === 'condition' &&
        node.config.when.rules.every(
          (rule) =>
            'field' in rule &&
            (!rule.field.endsWith('.paidAmountFen') ||
              rule.operator === 'gte' ||
              rule.operator === 'gt'),
        )
      )
        return distinguish(id, '实付门槛')
      return distinguish(id, '实付金额')
    }
    return distinguish(id, label)
  }
  function distinguish(id: string, label: string) {
    const node = nodes.find((n) => n.id === id)!
    const peers = nodes.filter((n) => n.type === node.type)
    return peers.length > 1 ? label + '（' + (peers.indexOf(node) + 1) + '）' : label
  }
  function display(id: string, label: string, value: string, graph: WorkflowDefinition) {
    if (label.endsWith('判断字段')) {
      return conditionField(graph, upstream(graph, id), value)
    }
    return /券面额|实付门槛|实付金额 条件值|累计消费 条件值/.test(label)
      ? value.replace(/^¥(\d+(?:\.\d+)?)$/, '$1 元')
      : value
  }
  return (
    <table className="proposalChanges" aria-label="配置变更">
      <thead>
        <tr>
          <th>变更项</th>
          <th>修改前</th>
          <th>修改后</th>
        </tr>
      </thead>
      {patch.changes.map(({ nodeId, label, from, to, reason }, index) => (
        <tbody key={index}>
          <tr>
            <th scope="row">
              {locate ? (
                <button title={'定位节点 · ' + nodeId} onClick={() => locate(nodeId)}>
                  {title(nodeId, label)} ↗
                </button>
              ) : (
                title(nodeId, label)
              )}
            </th>
            <td>
              <del>{display(nodeId, label, from, patch.before.definition)}</del>
            </td>
            <td>
              <ins>{display(nodeId, label, to, patch.after.definition)}</ins>
            </td>
          </tr>
          {reason && (
            <tr>
              <td colSpan={3}>{reason}</td>
            </tr>
          )}
        </tbody>
      ))}
    </table>
  )
}
