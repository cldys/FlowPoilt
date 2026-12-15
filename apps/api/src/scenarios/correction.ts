import { isDeepStrictEqual } from 'node:util'
import { ConflictException } from '@nestjs/common'
import {
  rewardBrief,
  workflowDocument,
  validateGraph,
  type RewardDecision,
  type SceneRun,
} from '@flowpilot/contracts'
import type { EntityManager } from 'typeorm'
import { review } from '../review'
import { targets } from '../proposals'
import type { SessionRow } from './store'

export async function advice(tx: EntityManager, s: SessionRow, r: SceneRun | null) {
  if (
    s.code !== 'S05' ||
    !r?.assertions ||
    !isDeepStrictEqual(s.draft.definition, r.definitionSnapshot)
  )
    return
  const misses = r.assertions.filter((a) => a.differences.length > 0)
  if (!misses.length) return
  const result = await review(
    {
      instruction: rewardBrief,
      source: 'demo',
      revision: s.revision + 1,
      document: s.draft,
      review: { runId: r.id },
    },
    misses,
    { owner: s.id, db: tx.connection, messageId: r.id, signal: new AbortController().signal },
  )
  return result.patch
}
export async function correct(
  tx: EntityManager,
  s: SessionRow,
  r: SceneRun | null,
  decision: RewardDecision,
) {
  if (!['S03', 'S05'].includes(s.code) || !r?.done) throw new ConflictException()
  if (decision.kind === 'manual') {
    const { amount, coupon } = targets(s.draft)
    if (!amount || !coupon) throw new ConflictException()
    amount.rule.operator = decision.operator
    coupon.config.limit = decision.limit
  } else {
    const patch = await advice(tx, s, r)
    if (!patch) throw new ConflictException()
    if (decision.kind === 'accept') s.draft = patch.after
  }
  s.draft = workflowDocument.parse(s.draft)
  if (validateGraph(s.draft.definition).length) throw new ConflictException()
}
