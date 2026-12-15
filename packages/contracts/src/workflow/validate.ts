import {
  registry,
  type WorkflowDefinition,
  type Condition,
  type Output,
  type WorkflowNode,
} from './schema'

export type Problem = { nodeId?: string; field: string; message: string }
export type Variables = Map<string, Output>
export function upstream(graph: WorkflowDefinition, id: string): Variables {
  const fields: Variables = new Map()
  const visited = new Set([id])
  while (true) {
    const parents = graph.edges.filter((e) => e.target === id)
    if (parents.length !== 1) break
    const parent = graph.nodes.find((n) => n.id === parents[0]!.source)
    if (!parent || visited.has(parent.id)) break
    visited.add(parent.id)
    for (const [name, out] of Object.entries(registry[parent.type].outputs))
      fields.set(parent.id + '.' + name, out)
    id = parent.id
  }
  return fields
}
export function matches(group: Condition, values: Record<string, unknown>): boolean {
  const check = (rule: Condition['rules'][number]): boolean => {
    if ('logic' in rule) return matches(rule, values)
    const actual = values[rule.field],
      target = rule.value
    if (typeof actual !== typeof target) return false
    switch (rule.operator) {
      case 'eq':
        return actual === target
      case 'ne':
        return actual !== target
    }
    if (typeof actual !== 'number' || typeof target !== 'number') return false
    switch (rule.operator) {
      case 'gt':
        return actual > target
      case 'gte':
        return actual >= target
      case 'lt':
        return actual < target
      case 'lte':
        return actual <= target
    }
  }
  return group.logic === 'and' ? group.rules.every(check) : group.rules.some(check)
}
export function interpolate(text: string, read: (field: string) => string) {
  return text.replace(/\{\{([^{}]*)\}\}/g, (_, field: string) => read(field.trim()))
}
function references(
  node: WorkflowNode,
  vars: Variables,
  report: (field: string, message: string) => void,
) {
  function walk(group: Condition, path: string) {
    group.rules.forEach((rule, i) => {
      const key = path + '.rules.' + i
      if ('logic' in rule) return walk(rule, key)
      if (!vars.has(rule.field)) report(key + '.field', '上游变量不可用 · ' + rule.field)
    })
  }
  if (node.type === 'condition') walk(node.config.when, 'when')
  const key = node.type === 'sms' ? 'message' : 'prompt'
  const content =
    node.type === 'sms'
      ? node.config.message
      : node.type === 'copy' || node.type === 'classify'
        ? node.config.prompt
        : ''
  const remaining = interpolate(content, (field) => {
    if (!vars.has(field)) report(key, '上游变量不可用 · ' + field)
    return ''
  })
  if (remaining.includes('{{') || remaining.includes('}}'))
    report(key, '请用双花括号完整引用变量')
}
export function validateGraph(graph: WorkflowDefinition): Problem[] {
  const { nodes, edges } = graph
  const problems: Problem[] = []
  const starts = nodes.filter((n) => registry[n.type].group === '触发')
  if (!starts.length) problems.push({ field: 'nodes', message: '请添加一个触发节点' })
  const reached = new Set<string>()
  const visiting = new Set<string>(),
    done = new Set<string>()
  const visit = (id: string, fromStart: boolean) => {
    if (visiting.has(id)) {
      problems.push({ nodeId: id, field: 'edges', message: '检测到回连环路' })
      return
    }
    if (done.has(id)) return
    visiting.add(id)
    if (fromStart) reached.add(id)
    for (const e of edges) if (e.source === id) visit(e.target, fromStart)
    visiting.delete(id)
    done.add(id)
  }
  if (starts[0]) visit(starts[0].id, true)
  for (const node of nodes) {
    const id = node.id
    visit(id, false)
    const report = (field: string, message: string) => {
      problems.push({ nodeId: id, field, message })
    }
    const meta = registry[node.type]
    if (!reached.has(id)) report('edges', '从触发节点无法到达')
    const inputs = edges.filter((e) => e.target === id)
    if (meta.group === '触发') {
      if (starts.length !== 1) report('type', '只允许一个触发节点')
      if (inputs.length) report('edges', '触发节点不能有入边')
    } else if (inputs.length > 1) report('edges', '暂不支持多个分支汇聚')
    for (const port of meta.ports) {
      if (!edges.some((e) => e.source === id && e.sourcePort === port))
        report(port, '请连接' + { yes: '「是」', no: '「否」', next: '下游' }[port] + '出口')
    }
    references(node, upstream(graph, id), report)
  }
  return problems
}
