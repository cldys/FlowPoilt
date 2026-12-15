import { BadRequestException, ConflictException } from '@nestjs/common'
import type { EntityManager } from 'typeorm'
import type { SceneAction, SceneRun, SceneMeta } from '@flowpilot/contracts'
import { newSimulation, assess, advanceSimulation } from '@flowpilot/simulation-engine'
import { readRun, type SessionRow } from './store'

function checkpoints(s: SessionRow, r: SceneRun) {
  const start = Date.parse(r.initialState.startAt)
  const hour = 3600000
  if (s.code === 'S01')
    return [start, start + 48 * hour, start + 72 * hour - 1000, start + 72 * hour]
  if (s.code === 'S04') return [start, start + 48 * hour, start + 168 * hour]
  if (s.code === 'S03') return r.events.map((e) => Date.parse(e.occurredAt))
  return []
}
async function fresh(tx: EntityManager, s: SessionRow, mode: string) {
  const { card, sample } = s.seed
  let { events, expected } = sample
  if (mode === 'lastTwo') {
    if (s.code !== 'S03') throw new BadRequestException()
    events = events.slice(-2)
    expected = expected!.slice(-2)
  }
  const sim = newSimulation(s.draft.definition, { initialState: sample.initialState, events })
  const meta: SceneMeta = { step: 0, mode, layout: s.draft.layout }
  const [row] = await tx.query(
    `INSERT INTO simulation_runs(scene_id,generation,name,definition_snapshot,initial_state,events,expected,state,scene_meta)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [
      s.id,
      s.generation,
      card.title,
      sim.definitionSnapshot,
      sim.initialState,
      JSON.stringify(sim.events),
      JSON.stringify(expected),
      sim.state,
      meta,
    ],
  )
  s.runId = row.id
}
export async function execute(tx: EntityManager, s: SessionRow, cmd: SceneAction) {
  if (cmd.action !== 'next') await fresh(tx, s, cmd.action === 'start' ? cmd.mode : 'normal')
  if (!s.runId) throw new ConflictException()
  const run = await readRun(tx, s, s.runId)
  if (run.done) throw new ConflictException()
  const times = checkpoints(s, run)
  const target = cmd.action === 'all' ? undefined : times[run.meta.step]
  await advanceSimulation(
    run,
    target === undefined
      ? { mode: 'all' }
      : { mode: 'until', at: new Date(target).toISOString() },
  )
  run.meta.step = target === undefined ? Math.max(1, times.length) : run.meta.step + 1
  const assertions = assess(run.state, run.events, run.expected)
  await tx.query(
    'UPDATE simulation_runs SET state=$4,assertions=$5,scene_meta=$6,version=version+1 WHERE id=$1 AND scene_id=$2 AND generation=$3',
    [run.id, s.id, s.generation, run.state, JSON.stringify(assertions), run.meta],
  )
}
