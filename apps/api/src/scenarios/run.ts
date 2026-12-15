import { BadRequestException, ConflictException } from '@nestjs/common'
import type { EntityManager } from 'typeorm'
import { createNode, workflowDocument } from '@flowpilot/contracts'
import type { SceneAction, SceneRun, SceneMeta } from '@flowpilot/contracts'
import { newSimulation, assess, advanceSimulation } from '@flowpilot/simulation-engine'
import { readRun, type SessionRow } from './store'

function checkpoints(s: SessionRow, r: SceneRun) {
  const start = Date.parse(r.initialState.startAt)
  const hour = 3600000
  if (r.meta.mode === 'scheduled') return [start + 24 * hour - 1000, start + 24 * hour]
  if (s.code === 'S01')
    return [start, start + 48 * hour, start + 72 * hour - 1000, start + 72 * hour]
  if (s.code === 'S04') return [start, start + 48 * hour, start + 168 * hour]
  if (s.code === 'S03') return r.events.map((e) => Date.parse(e.occurredAt))
  return []
}
async function fresh(tx: EntityManager, s: SessionRow, cmd: SceneAction) {
  const mode = cmd.action === 'start' ? cmd.mode : 'normal'
  if (mode === 'exhaust' && s.code !== 'S06') throw new BadRequestException()
  let document = s.draft
  const { card, sample } = s.seed
  let { events, expected } = sample
  if (mode === 'lastTwo') {
    if (s.code !== 'S03') throw new BadRequestException()
    events = events.slice(-2)
    expected = expected!.slice(-2)
  }
  if (cmd.action === 'variant') {
    if (s.code === 'S01') {
      const points = document.definition.nodes.find((n) => n.type === 'points')
      if (!points) throw new ConflictException()
      points.config.points = cmd.alternate ? 50 : 100
    } else if (s.code === 'S04') {
      const condition = document.definition.nodes.find((n) => n.id === 'dormant')
      const check = condition?.type === 'condition' && condition.config.when.rules[0]
      if (!check || !('field' in check)) throw new ConflictException()
      check.operator = cmd.alternate ? 'gte' : 'gt'
    } else throw new BadRequestException()
  }
  if (cmd.action === 'levels') {
    if (s.code !== 'S02' || new Set(cmd.users).size !== cmd.users.length)
      throw new BadRequestException()
    const selected = new Set<string>(cmd.users)
    events = events.filter((e) => selected.has(e.userId))
    expected = expected!.filter((e) => selected.has(e.userId))
    const medium = document.definition.nodes.find((n) => n.id === 'medium')
    const rule = medium?.type === 'condition' && medium.config.when.rules[0]
    if (!rule || !('field' in rule)) throw new ConflictException()
    rule.value = cmd.cutoff
  }
  if (mode === 'scheduled') {
    if (s.code !== 'S01') throw new BadRequestException()
    const at = new Date(Date.parse(sample.initialState.startAt) + 86400000).toISOString()
    const nodes = [
      createNode('manual'),
      { id: 'until', type: 'until', config: { at } },
      createNode('sms'),
      createNode('end'),
    ]
    document = workflowDocument.parse({
      definition: {
        schemaVersion: 1,
        nodes,
        edges: nodes
          .slice(1)
          .map((n, i) => ({ source: nodes[i]!.id, target: n.id, sourcePort: 'next' })),
      },
      layout: Object.fromEntries(nodes.map((n, i) => [n.id, { x: 0, y: i * 120 }])),
    })
    events = [
      {
        type: 'manual',
        userId: 'U02',
        eventId: 'scheduled',
        occurredAt: sample.initialState.startAt,
      },
    ]
    expected = [{ eventId: 'scheduled', userId: 'U02', sms: 1, points: 0, couponsFen: [] }]
  }
  const sim = newSimulation(document.definition, { initialState: sample.initialState, events })
  const meta: SceneMeta = { step: 0, mode, layout: document.layout }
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
  if (cmd.action === 'repeat') {
    if (s.code !== 'S03' || !s.runId) throw new ConflictException()
    const run = await readRun(tx, s, s.runId)
    if (!run.events.slice(0, run.state.cursor).some((e) => e.eventId === cmd.eventId))
      throw new ConflictException()
    run.meta.duplicateCount = (run.meta.duplicateCount ?? 0) + 1
    await tx.query(
      'UPDATE simulation_runs SET scene_meta=$4 WHERE id=$1 AND scene_id=$2 AND generation=$3',
      [run.id, s.id, s.generation, run.meta],
    )
    return
  }
  if (cmd.action !== 'next' && cmd.action !== 'tomorrow') await fresh(tx, s, cmd)
  if (!s.runId) throw new ConflictException()
  const run = await readRun(tx, s, s.runId)
  const extra = cmd.action === 'tomorrow'
  if (
    extra
      ? !run.done || s.code !== 'S01' || run.meta.mode !== 'normal' || run.meta.step !== 4
      : run.done
  )
    throw new ConflictException()
  const times = checkpoints(s, run)
  const target = extra
    ? run.state.now + 86400000
    : cmd.action === 'all' || cmd.action === 'variant'
      ? undefined
      : times[run.meta.step]
  await advanceSimulation(
    run,
    target === undefined
      ? { mode: 'all' }
      : { mode: 'until', at: new Date(target).toISOString() },
    s.code === 'S06' && cmd.action !== 'next'
      ? { pointTimeouts: run.meta.mode === 'exhaust' ? 3 : 1 }
      : undefined,
  )
  if (s.code === 'S06' && cmd.action === 'all') await advanceSimulation(run, { mode: 'all' })
  run.meta.step = extra
    ? 4
    : target === undefined
      ? Math.max(1, times.length)
      : run.meta.step + 1
  if (s.code === 'S06') run.meta.step = run.state.done ? 2 : 1
  if (extra) run.meta.mode = 'extended'
  const assertions = assess(run.state, run.events, run.expected)
  await tx.query(
    'UPDATE simulation_runs SET state=$4,assertions=$5,scene_meta=$6,version=version+1 WHERE id=$1 AND scene_id=$2 AND generation=$3',
    [run.id, s.id, s.generation, run.state, JSON.stringify(assertions), run.meta],
  )
}
