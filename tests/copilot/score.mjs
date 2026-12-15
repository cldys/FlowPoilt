import { predictFindings } from '../../apps/api/dist/review.js'
import { contracts as c } from './fixture.mjs'

export async function scoreReview(gateway) {
  const cases = []
  for (const [operator, limit] of [
    ['gte', 'campaign'],
    ['gt', 'campaign'],
    ['gte', 'day'],
    ['gt', 'day'],
  ]) {
    const { definition } = c.template('reward')
    definition.nodes.find((n) => n.id === 'condition').config.when.rules[1].operator = operator
    definition.nodes.find((n) => n.id === 'coupon').config.limit = limit
    const gold = [
      ...(operator === 'gt' ? ['condition/operator'] : []),
      ...(limit === 'day' ? ['coupon/limit'] : []),
    ]
    let found = [],
      call,
      parsed = false
    try {
      const output = await predictFindings(
        gateway,
        c.rewardBrief,
        definition,
        [],
        AbortSignal.timeout(16000),
        async (c) => {
          call = c
        },
      )
      found = output.map((f) => f.nodeId + '/' + f.field)
      parsed = true
    } catch {
      // A broken response is a miss, never a valid negative.
    }
    const fp = found.filter((f, i) => !gold.includes(f) || found.indexOf(f) !== i).length
    const fn = gold.filter((f) => !found.includes(f)).length
    cases.push({
      operator,
      limit,
      parsed,
      falsePositive: fp,
      falseNegative: fn,
      hit: parsed && !fp && !fn,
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
