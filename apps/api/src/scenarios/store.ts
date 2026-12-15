import { ConflictException, GoneException, NotFoundException } from '@nestjs/common'
import type { DataSource, EntityManager } from 'typeorm'
import type { Scene, SceneProgress, SceneRun, SceneHistory } from '@flowpilot/contracts'
import { advice } from './correction'
import { sceneActive } from '@flowpilot/database'

export type SessionRow = Omit<Scene, 'current' | 'history'>
export const identity = 'id,code,generation,revision,run_id AS "runId"'
const fields = identity + ',seed,draft'
const runFields = `id,name,version,created_at AS "createdAt",(state->>'done')::boolean AS done`
const reportFields =
  runFields +
  `,definition_snapshot AS "definitionSnapshot",initial_state AS "initialState",events,state,expected,assertions,scene_meta AS meta`
export function locked<T>(
  db: DataSource,
  owner: string,
  work: (tx: EntityManager) => Promise<T>,
) {
  return db.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [owner])
    return work(tx)
  })
}
export async function own(
  tx: EntityManager,
  owner: string,
  id: string,
  touch = true,
): Promise<SessionRow> {
  const [row] = await tx.query(
    `SELECT ${fields},(${sceneActive}) AS active FROM scenario_sessions WHERE id=$1 AND owner=$2 FOR UPDATE`,
    [id, owner],
  )
  if (!row) throw new NotFoundException()
  if (!row.active) throw new GoneException()
  delete row.active
  if (touch)
    await tx.query('UPDATE scenario_sessions SET touched=clock_timestamp() WHERE id=$1', [id])
  return row
}
export async function readRun(tx: EntityManager, s: SessionRow, id: string): Promise<SceneRun> {
  const [run] = await tx.query(
    `SELECT ${reportFields} FROM simulation_runs WHERE scene_id=$1 AND generation=$2 AND id=$3`,
    [s.id, s.generation, id],
  )
  if (!run) throw new NotFoundException()
  return run
}
export async function view(tx: EntityManager, s: SessionRow): Promise<Scene> {
  const current = s.runId ? await readRun(tx, s, s.runId) : null
  const history: SceneHistory[] = await tx.query(
    `SELECT ${runFields} FROM simulation_runs WHERE scene_id=$1 AND generation=$2 ORDER BY created_at DESC,id DESC`,
    [s.id, s.generation],
  )
  const correction = (await advice(tx, s, current))?.changes
  return { ...s, current, history, correction }
}
export function mutate(
  db: DataSource,
  owner: string,
  id: string,
  input: Omit<SceneProgress, 'code' | 'id'> & { key: string },
  operation: string,
  work: (tx: EntityManager, s: SessionRow) => Promise<void>,
) {
  return locked(db, owner, async (tx) => {
    const s = await own(tx, owner, id)
    const signature = operation + JSON.stringify(input)
    const [prior] = await tx.query(
      'SELECT signature FROM scenario_receipts WHERE scene_id=$1 AND key=$2',
      [id, input.key],
    )
    if (prior) {
      if (prior.signature !== signature) throw new ConflictException()
      return view(tx, s)
    }
    if (
      s.revision !== input.revision ||
      s.generation !== input.generation ||
      s.runId !== input.runId
    )
      throw new ConflictException()
    await work(tx, s)
    const [updated] = await tx.query(
      `WITH saved AS (
 UPDATE scenario_sessions SET draft=$2,run_id=$3,revision=revision+1 WHERE id=$1 AND generation=$4 RETURNING *
 ) SELECT ${fields} FROM saved`,
      [id, s.draft, s.runId, s.generation],
    )
    if (!updated) throw new ConflictException()
    await tx.query('INSERT INTO scenario_receipts(scene_id,key,signature) VALUES ($1,$2,$3)', [
      id,
      input.key,
      signature,
    ])
    return view(tx, updated)
  })
}

// Runs reference the exact session generation. Remove that generation before advancing it.
export async function restore(tx: EntityManager, s: SessionRow) {
  await tx.query('DELETE FROM simulation_runs WHERE scene_id=$1 AND generation=$2', [
    s.id,
    s.generation,
  ])
  await tx.query('DELETE FROM scenario_receipts WHERE scene_id=$1', [s.id])
  const [updated] = await tx.query(
    `UPDATE scenario_sessions SET generation=generation+1,run_id=NULL,draft=seed->'original',touched=clock_timestamp()
 WHERE id=$1 AND generation=$2 RETURNING generation`,
    [s.id, s.generation],
  )
  const next = updated[0]
  if (!next) throw new ConflictException()
  s.generation = next.generation
  s.draft = s.seed.original
  s.runId = null
}
