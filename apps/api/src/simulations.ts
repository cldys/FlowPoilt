import {
  Body,
  BadRequestException,
  Controller,
  ConflictException,
  Param,
  ParseUUIDPipe,
  Get,
  NotFoundException,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common'
import { simulationStart, simulationAdvance, type SimulationRun } from '@flowpilot/contracts'
import { EngineError } from '@flowpilot/database'
import { simulationExamples } from './examples'
import {
  assess,
  trigger,
  newSimulation,
  advanceSimulation,
  SimulationError,
} from '@flowpilot/simulation-engine'
import { Services } from './services'
import { Actor, Needs, SessionGuard, type Session } from './auth'

const summary = `id,workflow_id AS "workflowId",version,name,created_at AS "createdAt",(state->>'done')::boolean AS done`
const detail = `${summary},definition_snapshot AS "definitionSnapshot",initial_state AS "initialState",events,state,expected,assertions`
const owned = (lock = false) => `FROM simulation_runs WHERE EXISTS (
  SELECT 1 FROM active_workflows w WHERE w.id=simulation_runs.workflow_id AND w.owner_id=$1
  ${lock ? 'FOR SHARE' : ''}
)`

async function checked<T>(work: () => Promise<T>) {
  try {
    return await work()
  } catch (e) {
    if (e instanceof SimulationError) throw new BadRequestException(e.message)
    if (e instanceof EngineError)
      throw new BadRequestException({ message: '流程校验失败', issues: e.problems })
    throw e
  }
}

@Controller('simulations')
@UseGuards(SessionGuard)
@Needs('workflow:manage-own')
export class SimulationsController {
  constructor(private readonly services: Services) {}
  @Get()
  async list(@Actor() user: Session, @Query('workflowId', ParseUUIDPipe) workflowId: string) {
    const db = await this.services.connect()
    return db.query(
      `SELECT ${summary} ${owned()} AND workflow_id=$2 ORDER BY created_at DESC,id DESC LIMIT 50`,
      [user.profile.id, workflowId],
    )
  }
  @Get('examples')
  examples() {
    return simulationExamples()
  }
  @Get(':id')
  async read(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    const db = await this.services.connect()
    const [row] = await db.query(`SELECT ${detail} ${owned()} AND id=$2`, [user.profile.id, id])
    if (!row) throw new NotFoundException()
    return row
  }
  @Post()
  async create(@Actor() user: Session, @Body() body: unknown) {
    const parsed = simulationStart.safeParse(body)
    if (!parsed.success) throw new BadRequestException('请检查仿真起点、事件和画布内容')
    const { workflowId, name, initialState, events, definitionSnapshot, command, expected } =
      parsed.data
    const db = await this.services.connect()
    const [workflow] = await db.query(
      'SELECT id FROM active_workflows WHERE owner_id=$1 AND id=$2',
      [user.profile.id, workflowId],
    )
    if (!workflow) throw new NotFoundException()
    return checked(async () => {
      const run = newSimulation(definitionSnapshot, { initialState, events })
      if (expected) {
        const types = new Set(definitionSnapshot.nodes.map((n) => n.type))
        const triggers = events.filter((e) => {
          const key = trigger(e.type)
          return key && types.has(key)
        })
        const ids = new Set(expected.map((e) => e.eventId))
        if (
          ids.size !== expected.length ||
          ids.size !== triggers.length ||
          triggers.some((e) => !ids.has(e.eventId))
        )
          throw new BadRequestException('请为每笔触发事件提供一条独立预期')
      }
      if (command) await advanceSimulation(run, command)
      const [record] = await db.query(
        `INSERT INTO simulation_runs(workflow_id,name,definition_snapshot,initial_state,events,state,expected,assertions)
        SELECT id,$2,$3,$4,$5,$6,$7,$8 FROM active_workflows
        WHERE id=$1 AND owner_id=$9 FOR SHARE RETURNING ${detail}`,
        [
          workflowId,
          name,
          run.definitionSnapshot,
          run.initialState,
          JSON.stringify(run.events),
          run.state,
          JSON.stringify(expected ?? null),
          JSON.stringify(assess(run.state, run.events, expected)),
          user.profile.id,
        ],
      )
      if (!record) throw new NotFoundException()
      return record
    })
  }
  @Post(':id/advance')
  async advance(
    @Actor() user: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = simulationAdvance.safeParse(body)
    if (!parsed.success) throw new BadRequestException('仿真版本或时间指令无效')
    const { version, command } = parsed.data
    const db = await this.services.connect()
    return checked(() =>
      db.transaction(async (tx) => {
        const [row]: SimulationRun[] = await tx.query(
          `SELECT ${detail} ${owned(true)} AND id=$2 FOR UPDATE`,
          [user.profile.id, id],
        )
        if (!row) throw new NotFoundException()
        if (row.version !== version) throw new ConflictException('仿真进度已变化，请重新加载')
        if (row.done && command.mode !== 'until') throw new ConflictException('本轮已结束')
        await advanceSimulation(
          {
            definitionSnapshot: row.definitionSnapshot,
            initialState: row.initialState,
            events: row.events,
            state: row.state,
          },
          command,
        )
        const [updated] = await tx.query(
          `WITH updated AS (
             UPDATE simulation_runs SET state=$2,assertions=$3,version=version+1 WHERE id=$1 RETURNING *
           ) SELECT ${detail} FROM updated`,
          [id, row.state, JSON.stringify(assess(row.state, row.events, row.expected))],
        )
        return updated
      }),
    )
  }
}
