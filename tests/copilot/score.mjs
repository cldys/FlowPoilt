import { auditFlow } from '../../apps/api/dist/flow-audit.js'
import { contracts as c } from './fixture.mjs'

// Score the failure path independently of how the condition is expressed.
export async function scoreReview(gateway) {
  const cases = []
  for (const [operator, value, inverted] of [
    ['eq', true, false],
    ['eq', false, true],
    ['ne', false, false],
    ['ne', true, true],
  ]) {
    const { definition } = c.template('bundle')
    const condition = definition.nodes.find((n) => n.id === 'issued')
    Object.assign(condition.config.when.rules[0], { operator, value })
    let findings, call
    try {
      findings = await auditFlow(gateway, definition, AbortSignal.timeout(45000), async (c) => {
        call = c
      })
    } catch {
      // A broken response is a miss, never a valid negative.
    }
    const flagged = findings?.some(
      (f) =>
        f.level === 'risk' &&
        /失败|未发|拦截|未成功|反转|颠倒/.test(f.title + f.impact) &&
        /积分|短信|通知|赠分/.test(f.title + f.impact),
    )
    cases.push({
      operator,
      value,
      findings,
      parsed: !!findings,
      falsePositive: Number(!inverted && !!flagged),
      falseNegative: Number(inverted && !flagged),
      hit: flagged === inverted,
      call,
    })
  }
  return {
    cases,
    parseRate: cases.filter((x) => x.parsed).length / cases.length,
    accuracy: cases.filter((x) => x.hit).length / cases.length,
    falsePositives: cases.reduce((n, x) => n + x.falsePositive, 0),
    falseNegatives: cases.reduce((n, x) => n + x.falseNegative, 0),
  }
}
