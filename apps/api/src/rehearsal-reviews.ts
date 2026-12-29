import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { BadRequestException, ConflictException } from '@nestjs/common'
import type { EntityManager } from 'typeorm'
import {
  checkText,
  sameCouponAmounts,
  type RehearsalSetSnapshot,
  type RehearsalRun,
  type RehearsalResult,
  type RehearsalScene,
  type ReviewRecord,
  type ReviewInput,
} from '@flowpilot/contracts'
import { summarize, verdict } from './rehearsal-checks'

// All inputs are read from jsonb snapshots. Changing the graph alone must not change this identity.
function inputKey({
  id,
  targetNodeId,
  check,
  expectationSource,
  uncertainFields,
  editedFields,
  sample: { initialState, events, expected },
}: RehearsalScene) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        id,
        targetNodeId,
        check,
        initialState,
        events,
        expected,
        expectationSource,
        uncertainFields,
        editedFields,
      }),
    )
    .digest('hex')
}

export async function criteria(
  db: EntityManager,
  set: RehearsalSetSnapshot,
): Promise<ReviewRecord[]> {
  if (!set.sourceDefinition) return []
  const entries = await db.query<{ entry: ReviewRecord }[]>(
    `
  SELECT DISTINCT ON (v.input_key, v.entry->>'eventId',v.entry->>'field') v.entry
   FROM rehearsal_reviews v JOIN rehearsal_runs r ON r.id=v.run_id
     JOIN rehearsal_sets s ON s.id=r.set_version_id
   WHERE s.workflow_id=$1 AND s.set_id=$2 AND v.input_key=ANY($3::text[])
   ORDER BY v.input_key, v.entry->>'eventId', v.entry->>'field', v.id DESC
 `,
    [set.workflowId, set.setId, set.scenes.map(inputKey)],
  )
  return entries.map((x) => x.entry).filter((x) => x.expected !== undefined)
}

export function describe(set: RehearsalSetSnapshot, rows: ReviewRecord[]) {
  return rows.map(({ sceneId, eventId, field, expected }) => {
    const event = set.scenes
      .find((s) => s.id === sceneId)!
      .sample.events.find((e) => e.eventId === eventId)!
    return {
      sceneId,
      eventId,
      field,
      expected,
      label:
        event.userId +
        ' · ' +
        ('orderId' in event ? event.orderId : eventId) +
        ' · ' +
        checkText(field, expected!),
    }
  })
}

function basis(r: RehearsalResult) {
  return (r.checks ?? [])
    .filter((c) => c.field && c.wanted !== undefined)
    .map((c) => JSON.stringify([c.eventId, c.field, c.wanted]))
    .sort()
}
function comparable(item: RehearsalResult) {
  return (
    item.status !== 'failed' &&
    ['passed', 'failed'].includes(verdict(item)) &&
    !item.checks?.some((c) => c.kind === 'question' && c.wanted === undefined)
  )
}

// Freeze the comparison even for scenes that won't execute until a later batch.
export function compareWith(
  set: RehearsalSetSnapshot,
  results: RehearsalResult[],
  prior?: RehearsalRun,
) {
  if (!set.sourceDefinition || (prior && !prior.summary)) return
  for (const item of results) {
    if (prior) {
      const prev = prior.results.find((p) => p.sceneId === item.sceneId)
      const current = set.scenes.find((s) => s.id === item.sceneId)!
      const before = prior.set.scenes.find((s) => s.id === item.sceneId)
      item.baseline = {
        id: prior.id,
        input:
          !prev || !before
            ? 'added'
            : inputKey(current) !== inputKey(before)
              ? 'edited'
              : 'same',
        failed: prev?.verdict === 'failed',
        basis: prev && comparable(prev) ? basis(prev) : undefined,
      }
    }
    const frozen = item.baseline
    if (!frozen || item.status === 'pending' || item.comparison) continue
    if (frozen.input !== 'same') item.comparison = frozen.input
    else if (!comparable(item) || !isDeepStrictEqual(frozen.basis, basis(item)))
      item.comparison = 'changed'
    else if (item.verdict === 'failed')
      item.comparison = frozen.failed ? 'stillFailed' : 'newFailure'
    else item.comparison = frozen.failed ? 'fixed' : 'same'
  }
}

export async function recordReview(
  db: EntityManager,
  run: RehearsalRun,
  author: string,
  input: ReviewInput,
) {
  const { sceneId, eventId, field, decision, requestId, version } = input
  if (!run.summary || !run.done || run.scope === 'debug')
    throw new BadRequestException('请选择已结束的新版预演')
  const prev = run.reviews?.find((r) => r.requestId === requestId)
  if (prev) {
    if (
      prev.version !== version ||
      prev.sceneId !== sceneId ||
      prev.eventId !== eventId ||
      prev.field !== field ||
      prev.decision !== decision ||
      (decision === 'reject' && !isDeepStrictEqual(prev.expected, input.expected))
    )
      throw new ConflictException('请勿重复使用其他决定的请求编号')
    return
  }
  if (version !== run.version) throw new ConflictException('确认记录已更新，请刷新后重新核对')
  const item = run.results.find((r) => r.sceneId === sceneId)
  const check = item?.checks?.find(
    (c) => c.kind === 'question' && c.eventId === eventId && c.field === field,
  )
  if (!item || !check || check.actual === undefined)
    throw new BadRequestException('没有对应的待确认问题')
  const expected = decision === 'accept' ? check.actual : input.expected
  const identical =
    item.assertions && Array.isArray(expected) && Array.isArray(check.actual)
      ? sameCouponAmounts(expected, check.actual)
      : isDeepStrictEqual(expected, check.actual)
  if (decision === 'reject' && identical)
    throw new BadRequestException('填写的预期与实际一致，请重新核对')
  const entry: ReviewRecord = {
    ...input,
    expected,
    actual: check.actual,
    author,
    at: new Date().toISOString(),
  }
  const scene = run.set.scenes.find((s) => s.id === sceneId)!
  await db.query(
    'INSERT INTO rehearsal_reviews(run_id,request_id,input_key,entry) VALUES ($1,$2,$3,$4)',
    [run.id, requestId, inputKey(scene), entry],
  )
  check.decision = decision
  check.wanted = expected
  check.status = decision === 'accept' ? 'passed' : decision === 'reject' ? 'failed' : 'risk'
  item.verdict = verdict(item)
  delete item.comparison
  compareWith(run.set, [item])
  await db.query(
    'UPDATE rehearsal_runs SET version=version+1,results=$2,summary=$3 WHERE id=$1',
    [run.id, JSON.stringify(run.results), summarize(run.results)],
  )
}
