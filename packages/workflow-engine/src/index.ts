import {
  workflowDefinition,
  validateGraph,
  registry,
  matches,
  interpolate,
  workflowNode,
  type Condition,
  type Port,
  type WorkflowNode,
  type Problem,
} from '@flowpilot/contracts'

export type Values = Record<string, string | number | boolean>
export type Outputs = Record<string, Values>
export type Reply = { nodeId: string; output: Values }
type Input = { node: WorkflowNode; variables: Values }
export type Transition = Input & { output: Values } & (
    | { status: 'advance'; port: Port; nextNodeId: string }
    | { status: 'end'; reason: string; port: null; nextNodeId: null }
  )
export class EngineError extends Error {
  constructor(readonly problems: Problem[]) {
    super(
      problems
        .map((p) => [p.nodeId, p.field, p.message].filter(Boolean).join(' · '))
        .join('；'),
    )
  }
}
function fail(nodeId: string, field: string, message: string): never {
  throw new EngineError([{ nodeId, field, message }])
}
function validateValue(node: WorkflowNode, key: string, value: unknown) {
  const kind = Object.hasOwn(registry[node.type].outputs, key)
    ? registry[node.type].outputs[key]!.kind
    : undefined
  const valid =
    kind === 'money'
      ? typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      : kind === 'number'
        ? Number.isFinite(value)
        : kind === 'string'
          ? typeof value === 'string' && !!value.trim()
          : kind === 'boolean' && typeof value === 'boolean'
  if (!valid) fail(node.id, key, '节点输出缺失或类型不正确')
}
function checkOutput(node: WorkflowNode, output: Values) {
  const fields = registry[node.type].outputs
  for (const k of new Set([...Object.keys(fields), ...Object.keys(output)]))
    validateValue(node, k, output[k])
  if (node.type === 'classify' && !node.config.categories.includes(String(output.category)))
    fail(node.id, 'category', '分类不在允许范围内')
  if (node.type === 'copy' && Array.from(String(output.text)).length > node.config.maxLength)
    fail(node.id, 'text', '文案过长')
}

// The parsed snapshot and indexes stay private. Every call returns detached data.
export function compileWorkflow(raw: unknown) {
  const parsed = workflowDefinition.safeParse(raw)
  if (!parsed.success)
    throw new EngineError(
      parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    )
  const graph = parsed.data
  const problems = validateGraph(graph)
  if (problems.length) throw new EngineError(problems)
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]))
  const routes = new Map(graph.edges.map((e) => [e.source + '.' + e.sourcePort, e.target]))
  const start = graph.nodes.find((n) => registry[n.type].group === '触发')!

  function step(
    nodeId: string,
    outputs: Outputs,
    reply?: Reply,
  ): Transition | (Input & { status: 'request' }) {
    const original = nodes.get(nodeId)
    if (!original) fail(nodeId, 'id', '节点不存在')
    const node = structuredClone(original)
    const variables: Values = {}
    function read(field: string) {
      const [id, key] = field.split('.') as [string, string]
      const values = outputs[id]
      if (!values || !Object.hasOwn(values, key)) fail(nodeId, field, '缺少上游输出')
      const value = values[key]!
      validateValue(nodes.get(id)!, key, value)
      variables[field] = value
      return String(value)
    }
    function visit(group: Condition) {
      for (const rule of group.rules) {
        if ('logic' in rule) visit(rule)
        else read(rule.field)
      }
    }
    function advance(port: Port, output: Values): Transition {
      return {
        status: 'advance',
        node,
        variables,
        output,
        port,
        nextNodeId: routes.get(nodeId + '.' + port)!,
      }
    }
    if (reply && (reply.nodeId !== nodeId || node.type === 'condition' || node.type === 'end'))
      fail(nodeId, 'reply', '结果与当前节点不匹配')
    if (node.type === 'condition') {
      visit(node.config.when)
      const matched = matches(node.config.when, variables)
      return advance(matched ? 'yes' : 'no', { matched })
    }
    if (node.type === 'end') {
      const { reason } = node.config
      return {
        status: 'end',
        node,
        variables,
        output: { reason },
        reason,
        port: null,
        nextNodeId: null,
      }
    }
    if (node.type === 'sms') node.config.message = interpolate(node.config.message, read)
    if (node.type === 'classify' || node.type === 'copy')
      node.config.prompt = interpolate(node.config.prompt, read)
    if (!workflowNode.safeParse(node).success)
      fail(nodeId, 'config', '变量替换后配置不符合节点约束')
    if (!reply) return { status: 'request', node, variables }
    checkOutput(node, reply.output)
    return advance('next', { ...reply.output })
  }
  return { entry: start.id, trigger: start.type, step }
}
