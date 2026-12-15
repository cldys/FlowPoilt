import { ConflictException, BadRequestException } from '@nestjs/common'
import type { EntityManager } from 'typeorm'
import { validateGraph, workflowDocument, type SceneProgress } from '@flowpilot/contracts'
import { createDraft } from '../workflows'
import type { SessionRow } from './store'
export async function saveDraft(
  tx: EntityManager,
  s: SessionRow,
  user: string,
  input: Pick<SceneProgress, 'generation' | 'revision' | 'runId'> & { key: string },
) {
  const signature = 'copy/' + user + JSON.stringify(input)
  const [previous] = await tx.query(
    'SELECT signature,response FROM scenario_receipts WHERE scene_id=$1 AND key=$2',
    [s.id, input.key],
  )
  if (previous) {
    if (previous.signature !== signature) throw new ConflictException()
    return previous.response
  }
  if (
    s.generation !== input.generation ||
    s.revision !== input.revision ||
    s.runId !== input.runId
  )
    throw new ConflictException()
  // Only server-built definitions with narrowly scoped edits can enter the workspace.
  const result = workflowDocument.safeParse({
    definition: s.draft.definition,
    layout: s.draft.layout,
  })
  if (!result.success || validateGraph(result.data.definition).length)
    throw new BadRequestException()
  const { id } = await createDraft(tx, user, {
    title: s.seed.card.title + ' · 体验副本',
    brief: '',
    document: result.data,
  })
  await tx.query(
    'INSERT INTO scenario_receipts(scene_id,key,signature,response) VALUES($1,$2,$3,$4)',
    [s.id, input.key, signature, { id }],
  )
  return { id }
}
