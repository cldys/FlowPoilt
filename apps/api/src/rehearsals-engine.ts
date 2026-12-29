import { checkScene, summarize, verdict } from './rehearsal-checks'
import { BadRequestException } from '@nestjs/common'
import {
  caseExpectations,
  type RehearsalResult,
  type RehearsalSetSnapshot,
  type RehearsalStart,
  type SimulationCommand,
  type WorkflowDefinition,
} from '@flowpilot/contracts'
import { EngineError } from '@flowpilot/database'
import {
  advanceSimulation,
  assess,
  newSimulation,
  SimulationError,
  trigger,
} from '@flowpilot/simulation-engine'

// Validate even the scenes the first request won't advance. A malformed selection
// must not leave a partially created run that cannot be resumed.
export function prepare(
  set: Pick<RehearsalSetSnapshot, 'scenes'>,
  input: Pick<RehearsalStart, 'definitionSnapshot' | 'sceneIds'>,
): RehearsalResult[] {
  const { definitionSnapshot: definition } = input
  const types = new Set(definition.nodes.map((n) => n.type))
  let eventCount = 0
  let work = 0
  return input.sceneIds.map((sceneId) => {
    const scene = set.scenes.find((s) => s.id === sceneId)
    if (!scene) throw new BadRequestException('所选场景不属于这个版本，请重新选择')
    const { initialState, events, expected } = scene.sample
    const matching = events.filter((e) => {
      const type = trigger(e.type)
      return type && types.has(type)
    })
    if (!matching.length)
      throw new BadRequestException(scene.name + '没有匹配当前流程的触发事件，请核对或重新生成')
    if (
      expected &&
      (matching.length !== expected.length ||
        matching.some((e) => !expected.some((a) => a.eventId === e.eventId)))
    )
      throw new BadRequestException(scene.name + '需要为每笔触发事件提供一条独立预期，或仅观察')
    eventCount += events.length
    work += matching.length * definition.nodes.length
    if (eventCount > 1000 || work > 10000)
      throw new BadRequestException('每轮最多 1000 个事件、10000 次节点计算，请拆组预演')
    try {
      const { state } = newSimulation(definition, { initialState, events })
      return { sceneId, state, assertions: null, status: 'pending' }
    } catch (err) {
      if (err instanceof EngineError)
        throw new BadRequestException({ message: '请先修复流程', issues: err.problems })
      if (err instanceof SimulationError)
        throw new BadRequestException(scene.name + ' · ' + err.message)
      throw err
    }
  })
}

export async function advanceBatch(
  set: RehearsalSetSnapshot,
  definitionSnapshot: WorkflowDefinition,
  results: RehearsalResult[],
  command?: SimulationCommand,
) {
  for (const item of results.filter((r) => r.status === 'pending').slice(0, 5)) {
    const scene = set.scenes.find((s) => s.id === item.sceneId)!
    const { initialState, events } = scene.sample
    const expected = caseExpectations(scene, item.criteria)
    const { state } = item
    if (command?.mode === 'until' && Date.parse(command.at) < state.now)
      throw new BadRequestException('虚拟时钟不能倒退')
    // The engine's cursor always indexes the stable chronological order.
    const timeline = [...events].sort(
      (a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt),
    )
    try {
      await advanceSimulation(
        { definitionSnapshot, initialState, events: timeline, state },
        command ?? { mode: 'all' },
      )
      if (!state.done) continue
      item.assertions = assess(state, timeline, expected)
      const error = state.jobs.find((j) => j.error)?.error
      if (error) {
        // Interrupted events have only a partial ledger. Keep the raw receipt,
        // but never infer a business discrepancy from work that did not finish.
        if (set.sourceDefinition) {
          for (const row of item.assertions ?? []) {
            const failure = row.differences.find((d) => d.field === 'error')
            if (failure) row.differences = [failure]
          }
        }
        item.status = 'failed'
        item.error = error
      } else if (!item.assertions) item.status = 'observed'
      else
        item.status = item.assertions.some((a) => a.differences.length) ? 'different' : 'passed'
    } catch (error) {
      // No other scene depends on this ledger. Never expose internal stack traces.
      item.status = 'failed'
      item.error =
        error instanceof SimulationError ? error.message : '场景执行失败，请核对输入并重新预演'
    }
  }
  if (set.sourceDefinition)
    for (const item of results) {
      if (item.status === 'pending' || item.checks) continue
      const scene = set.scenes.find((s) => s.id === item.sceneId)!
      item.checks = checkScene(scene, definitionSnapshot, item, set.sourceDefinition)
      item.verdict = verdict(item)
    }
  const count = (status: RehearsalResult['status']) =>
    results.filter((r) => r.status === status).length
  const pending = count('pending')
  return {
    summary: set.sourceDefinition ? summarize(results) : undefined,
    done: pending === 0,
    completed: results.length - pending,
    failed: count('failed'),
    different: count('different'),
    observed: count('observed'),
  }
}
