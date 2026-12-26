import {
  upstream,
  type Condition,
  type Variables,
  type WorkflowDefinition,
  type WorkflowNode,
} from '@flowpilot/contracts'
import { opLabel, periods } from './model'

const symbols = { ...opLabel, eq: '=', ne: '≠' }

function display(value: string | boolean | number, money: boolean) {
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'string') return '「' + value + '」'
  if (!Number.isFinite(value)) return '待填写'
  return money ? value / 100 + ' 元' : value
}

// The upstream list starts at the nearest parent. Number duplicate sources
// in execution order so two queries of the same field remain distinguishable.
export function conditionField(definition: WorkflowDefinition, fields: Variables, key: string) {
  const field = fields.get(key)
  if (!field) return '待选择上游变量'
  const matches = [...fields].filter(([, value]) => value.label === field.label)
  if (matches.length < 2) return field.label
  const index = matches.length - matches.findIndex(([name]) => name === key)
  const source = definition.nodes.find((node) => node.id === key.split('.')[0])
  const origin =
    source?.type === 'orders'
      ? '第 ' + index + ' 次查询 · ' + periods[source.config.period]
      : source?.type === 'user'
        ? '第 ' + index + ' 次查询'
        : '第 ' + index + ' 次'
  return origin + ' · ' + field.label
}

export function conditionText(
  node: Extract<WorkflowNode, { type: 'condition' }>,
  definition: WorkflowDefinition,
) {
  const fields = upstream(definition, node.id)
  function expression(group: Condition): string {
    return group.rules
      .map((rule) => {
        if ('logic' in rule) return '（' + expression(rule) + '）'
        const field = fields.get(rule.field)
        if (!field) return '待选择上游变量'
        return (
          conditionField(definition, fields, rule.field) +
          ' ' +
          symbols[rule.operator] +
          ' ' +
          display(rule.value, field.kind === 'money')
        )
      })
      .join(group.logic === 'and' ? ' 且 ' : ' 或 ')
  }
  return expression(node.config.when)
}
