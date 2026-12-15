import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import {
  operators,
  type Comparison,
  type Variables,
  type Condition,
} from '@flowpilot/contracts'
import { opLabel } from './model'

export function NumberField({
  value,
  change,
  label,
  money = false,
}: {
  value: number
  change: (n: number) => void
  label: string
  money?: boolean
}) {
  const [raw, setRaw] = useState<string>()
  return (
    <input
      aria-label={label}
      inputMode={money ? 'decimal' : 'numeric'}
      value={raw ?? (Number.isFinite(value) ? String(value / (money ? 100 : 1)) : '')}
      onBlur={() => setRaw(undefined)}
      onChange={(e) => {
        const s = e.target.value
        setRaw(s)
        const valid = (money ? /^\d+(\.\d{0,2})?$/ : /^\d+$/).test(s)
        change(valid ? Math.round(Number(s) * (money ? 100 : 1)) : NaN)
      }}
    />
  )
}
function fresh(vars: Variables, field = vars.keys().next().value ?? ''): Comparison {
  const kind = vars.get(field)?.kind
  return {
    field,
    operator: 'eq',
    value: kind === 'boolean' ? true : kind === 'string' ? '' : 0,
  }
}
type Props = {
  vars: Variables
  group: Condition
  change: (value: Condition) => void
  depth?: number
}
export function Rules({ vars, group, change, depth = 1 }: Props) {
  const { rules } = group
  const put = (i: number, r: Condition | Comparison) =>
    change({ ...group, rules: rules.map((v, j) => (i === j ? r : v)) })
  return (
    <div className="ruleGroup">
      <select
        aria-label="组合方式"
        value={group.logic}
        onChange={(e) => change({ ...group, logic: e.target.value === 'and' ? 'and' : 'or' })}
      >
        <option value="and">全部满足 · AND</option>
        <option value="or">任意满足 · OR</option>
      </select>
      {rules.map((r, i) => {
        const kind = 'field' in r ? vars.get(r.field)?.kind : undefined
        return (
          <div className="rule" key={i}>
            {rules.length > 1 && (
              <button
                className="dropRule"
                aria-label="删除条件"
                onClick={() => change({ ...group, rules: rules.filter((_, j) => i !== j) })}
              >
                <X size={14} />
              </button>
            )}
            {'logic' in r ? (
              <Rules vars={vars} group={r} depth={depth + 1} change={(g) => put(i, g)} />
            ) : (
              <>
                <select
                  aria-label="条件变量"
                  value={r.field}
                  onChange={(e) => put(i, fresh(vars, e.target.value))}
                >
                  {!kind && <option value={r.field}>待选择 · {r.field}</option>}
                  {[...vars].map(([key, out]) => (
                    <option key={key} value={key}>
                      {out.label} · {key.split('.')[0]}
                    </option>
                  ))}
                </select>
                <div className="pair">
                  <select
                    aria-label="比较方式"
                    value={r.operator}
                    onChange={(e) =>
                      put(i, { ...r, operator: e.target.value as Comparison['operator'] })
                    }
                  >
                    {operators
                      .filter(
                        (op) =>
                          kind === 'number' || kind === 'money' || op === 'eq' || op === 'ne',
                      )
                      .map((op) => (
                        <option key={op} value={op}>
                          {opLabel[op]}
                        </option>
                      ))}
                  </select>
                  {kind === 'boolean' ? (
                    <select
                      aria-label="判断值"
                      value={String(r.value)}
                      onChange={(e) => put(i, { ...r, value: e.target.value === 'true' })}
                    >
                      <option value="true">是</option>
                      <option value="false">否</option>
                    </select>
                  ) : kind === 'number' || kind === 'money' ? (
                    <NumberField
                      key={r.field}
                      label="判断值"
                      money={kind === 'money'}
                      value={Number(r.value)}
                      change={(v) => put(i, { ...r, value: v })}
                    />
                  ) : (
                    <input
                      aria-label="判断值"
                      disabled={!kind}
                      value={String(r.value)}
                      onChange={(e) => put(i, { ...r, value: e.target.value })}
                    />
                  )}
                  {kind === 'money' && <span>元</span>}
                </div>
              </>
            )}
          </div>
        )
      })}
      {rules.length < 10 && vars.size > 0 && (
        <div className="ruleActions">
          <button onClick={() => change({ ...group, rules: [...rules, fresh(vars)] })}>
            <Plus size={13} />
            条件
          </button>
          {depth < 3 && (
            <button
              onClick={() =>
                change({ ...group, rules: [...rules, { logic: 'or', rules: [fresh(vars)] }] })
              }
            >
              <Plus size={13} />
              条件组
            </button>
          )}
        </div>
      )}
    </div>
  )
}
