import { createHash, randomUUID } from 'node:crypto'
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common'
import type { EntityManager } from 'typeorm'
import {
  rehearsalReview,
  rehearsalAdvance,
  rehearsalRunsQuery,
  rehearsalSave,
  rehearsalSetsQuery,
  rehearsalStart,
  type RehearsalRun,
  type RehearsalSet,
  type RehearsalSetSnapshot,
} from '@flowpilot/contracts'
import { Actor, Needs, SessionGuard, type Session } from './auth'
import { Services } from './services'
import { criteria, describe, recordReview, compareWith } from './rehearsal-reviews'
import { requireRehearsalStorage } from './rehearsal-storage'
import { advanceBatch, prepare } from './rehearsals-engine'

const setColumns = `s.id, s.workflow_id AS "workflowId", s.set_id AS "setId",
  s.version,s.name,s.brief,s.source_definition AS "sourceDefinition",s.generation,s.created_at AS "createdAt"`
const runColumns = `r.id,r.workflow_id AS "workflowId",r.set_version_id AS "setVersionId",
  s.name,r.version,r.created_at AS "createdAt",r.scope,r.done,r.completed,r.total,r.failed,r.different,r.observed,r.summary`
const setInfo = `ARRAY(SELECT DISTINCT jsonb_array_elements_text(a.scene_ids)
   FROM rehearsal_runs a WHERE a.set_version_id=s.id ORDER BY 1) AS confirmed,
  (SELECT row_to_json(latest) FROM (
     SELECT ${runColumns} FROM rehearsal_runs r WHERE r.set_version_id=s.id
     ORDER BY r.created_at DESC,r.id DESC LIMIT 1
   ) latest) AS "lastRun"`
const ownedSets = `FROM rehearsal_sets s JOIN active_workflows w ON w.id=s.workflow_id
  WHERE w.owner_id=$1`
const ownedRuns = `FROM rehearsal_runs r JOIN rehearsal_sets s ON s.id=r.set_version_id
  JOIN active_workflows w ON w.id=r.workflow_id WHERE w.owner_id=$1`

async function one<T>(db: EntityManager, sql: string, args: unknown[]): Promise<T> {
  const [row] = await db.query(sql, args)
  if (!row) throw new NotFoundException()
  return row
}

async function readSet(db: EntityManager, owner: string, id: string) {
  const set = await one<RehearsalSet>(
    db,
    `SELECT ${setColumns},s.scenes,${setInfo} ${ownedSets} AND s.id=$2`,
    [owner, id],
  )
  if (set.sourceDefinition) set.carried = describe(set, await criteria(db, set))
  return set
}

async function readRun(db: EntityManager, owner: string, id: string, lock = false) {
  // Read decision history only after a competing writer has committed.
  if (lock) await one(db, `SELECT r.id ${ownedRuns} AND r.id=$2 FOR UPDATE OF w,r`, [owner, id])
  return one<RehearsalRun>(
    db,
    `
    SELECT ${runColumns},r.definition_snapshot AS "definitionSnapshot",r.scene_ids AS "sceneIds",r.results,
      COALESCE((SELECT jsonb_agg(v.entry ORDER BY v.id) FROM rehearsal_reviews v WHERE v.run_id=r.id),'[]') AS reviews,
      CASE WHEN r.summary IS NOT NULL THEN (r.results->0->'baseline'->>'id')::uuid ELSE (SELECT p.id FROM rehearsal_runs p JOIN rehearsal_sets prev ON prev.id=p.set_version_id
        WHERE p.workflow_id=r.workflow_id AND prev.set_id=s.set_id
          AND p.scope='full' AND p.done AND (p.created_at,p.id)<(r.created_at,r.id)
        ORDER BY p.created_at DESC,p.id DESC LIMIT 1) END AS "priorFullId",
      (SELECT row_to_json(snapshot) FROM (SELECT ${setColumns},s.scenes) snapshot) AS "set"
    ${ownedRuns} AND r.id=$2`,
    [owner, id],
  )
}

// Serialize creation per activity, including retries and concurrent edits. The
// same request can recover progress, but cannot be reused for a different input.
async function previous(
  db: EntityManager,
  owner: string,
  table: 'rehearsal_sets' | 'rehearsal_runs',
  input: { workflowId: string; requestId: string },
) {
  await one(db, 'SELECT id FROM active_workflows WHERE owner_id=$1 AND id=$2 FOR UPDATE', [
    owner,
    input.workflowId,
  ])
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex')
  const [existing] = await db.query(
    `SELECT id,request_hash FROM ${table} WHERE workflow_id=$1 AND request_id=$2`,
    [input.workflowId, input.requestId],
  )
  if (existing && existing.request_hash !== hash)
    throw new ConflictException('重复请求的内容不一致，请重新核对')
  return { id: existing?.id, hash }
}

async function page(
  db: EntityManager,
  columns: string,
  from: string,
  args: unknown[],
  options: { page: number; limit: number },
) {
  const [{ total }] = await db.query('SELECT count(*)::int AS total ' + from, args)
  const items = await db.query(
    `SELECT ${columns} ${from}
    ORDER BY "createdAt" DESC,id DESC LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
    [...args, options.limit, (options.page - 1) * options.limit],
  )
  return { items, total }
}

@Controller('rehearsals')
@UseGuards(SessionGuard)
@Needs('workflow:manage-own')
export class RehearsalsController {
  constructor(private readonly services: Services) {}

  @Get('sets')
  async sets(@Actor() user: Session, @Query() query: unknown) {
    const parsed = rehearsalSetsQuery.safeParse(query)
    if (!parsed.success) throw new BadRequestException('请核对活动及分页参数')
    const db = await this.services.connect()
    await requireRehearsalStorage(db.manager)
    return page(
      db.manager,
      `${setColumns},${setInfo},jsonb_array_length(s.scenes) AS count,
       ARRAY(SELECT DISTINCT sc->>'origin' FROM jsonb_array_elements(s.scenes) sc ORDER BY 1) AS origins,
       ARRAY(SELECT DISTINCT jsonb_array_elements_text(sc->'angles') FROM jsonb_array_elements(s.scenes) sc ORDER BY 1) AS angles`,
      ownedSets + ' AND s.workflow_id=$2',
      [user.profile.id, parsed.data.workflowId],
      parsed.data,
    )
  }

  @Get('sets/:id')
  async set(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    const db = await this.services.connect()
    await requireRehearsalStorage(db.manager)
    return readSet(db.manager, user.profile.id, id)
  }

  @Post('sets')
  async save(@Actor() user: Session, @Body() body: unknown) {
    const parsed = rehearsalSave.safeParse(body)
    if (!parsed.success)
      throw new BadRequestException('请核对场景名称、数据、预期和编号，每组最多 50 个场景')
    const input = parsed.data
    const { workflowId, baseId, copyOf, name, brief, scenes, requestId } = input
    const owner = user.profile.id
    const db = await this.services.connect()
    await requireRehearsalStorage(db.manager)
    return db.transaction(async (tx) => {
      const prior = await previous(tx, owner, 'rehearsal_sets', input)
      if (prior.id) return readSet(tx, owner, prior.id)
      let setId: string = randomUUID()
      let version = 1
      let sourceDefinition = input.sourceDefinition
      if (baseId || copyOf) {
        const source = await one<{
          set_id: string
          version: number
          latest: boolean
          original: RehearsalSetSnapshot['sourceDefinition']
        }>(
          tx,
          `
          SELECT set_id,version,s.source_definition AS original,NOT EXISTS(SELECT 1 FROM rehearsal_sets newer
            WHERE newer.set_id=s.set_id AND newer.version>s.version) AS latest
          FROM rehearsal_sets s WHERE s.id=$1 AND s.workflow_id=$2`,
          [baseId ?? copyOf, workflowId],
        )
        // New candidates carry their unresolved fields. Older AI cases still
        // need the original graph, including after supplementing a changed flow.
        if (
          sourceDefinition &&
          source.original &&
          scenes.some((s) => s.expectationSource === 'ai' && !s.uncertainFields)
        )
          sourceDefinition = source.original
        if (baseId) {
          if (!source.latest)
            throw new ConflictException('已有更新版本，请重新加载或复制成新组')
          setId = source.set_id
          version = source.version + 1
        }
      }
      const [{ id }] = await tx.query(
        `
        INSERT INTO rehearsal_sets(workflow_id,set_id,version,request_id,request_hash,name,brief,scenes,source_definition,generation)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [
          workflowId,
          setId,
          version,
          requestId,
          prior.hash,
          name,
          brief,
          JSON.stringify(scenes),
          sourceDefinition,
          input.generation,
        ],
      )
      return readSet(tx, owner, id)
    })
  }

  @Get('runs')
  async runs(@Actor() user: Session, @Query() query: unknown) {
    const parsed = rehearsalRunsQuery.safeParse(query)
    if (!parsed.success) throw new BadRequestException('请核对活动、报告范围及分页参数')
    const { workflowId, scope, done } = parsed.data
    const db = await this.services.connect()
    await requireRehearsalStorage(db.manager)
    return page(
      db.manager,
      runColumns,
      ownedRuns +
        ' AND r.workflow_id=$2 AND ($3::text IS NULL OR r.scope=$3) AND ($4::boolean IS NULL OR r.done=$4)',
      [user.profile.id, workflowId, scope ?? null, done ?? null],
      parsed.data,
    )
  }

  @Get('runs/:id')
  async run(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    const db = await this.services.connect()
    await requireRehearsalStorage(db.manager)
    return readRun(db.manager, user.profile.id, id)
  }

  @Post('runs')
  async start(@Actor() user: Session, @Body() body: unknown) {
    const parsed = rehearsalStart.safeParse(body)
    if (!parsed.success)
      throw new BadRequestException('请核对画布及场景选择。调试时请选择一个完整场景')
    const input = parsed.data
    const { workflowId, setVersionId, sceneIds, definitionSnapshot, requestId, command } = input
    const owner = user.profile.id
    const db = await this.services.connect()
    await requireRehearsalStorage(db.manager)
    return db.transaction(async (tx) => {
      const prior = await previous(tx, owner, 'rehearsal_runs', input)
      if (prior.id) return readRun(tx, owner, prior.id)
      const set = await one<RehearsalSetSnapshot>(
        tx,
        `SELECT ${setColumns},s.scenes FROM rehearsal_sets s
         WHERE s.id=$1 AND s.workflow_id=$2`,
        [setVersionId, workflowId],
      )
      const results = prepare(set, input)
      if (set.sourceDefinition) {
        const rows = await criteria(tx, set)
        for (const item of results)
          item.criteria = rows.filter((r) => r.sceneId === item.sceneId)
      }
      const scope = command
        ? 'debug'
        : sceneIds.length === set.scenes.length
          ? 'full'
          : 'partial'
      const counts = await advanceBatch(set, definitionSnapshot, results, command)
      if (set.sourceDefinition) {
        const [prev] = await tx.query(
          `SELECT r.id FROM rehearsal_runs r JOIN rehearsal_sets s ON r.set_version_id=s.id
        WHERE r.workflow_id=$1 AND s.set_id=$2 AND r.scope='full' AND r.done ORDER BY r.created_at DESC,r.id DESC LIMIT 1`,
          [workflowId, set.setId],
        )
        if (prev) compareWith(set, results, await readRun(tx, owner, prev.id))
      }
      const [{ id }] = await tx.query(
        `
        INSERT INTO rehearsal_runs(workflow_id,set_version_id,request_id,request_hash,definition_snapshot,
          scene_ids,scope,results,total,completed,failed,different,observed,done,summary)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [
          workflowId,
          setVersionId,
          requestId,
          prior.hash,
          definitionSnapshot,
          JSON.stringify(sceneIds),
          scope,
          JSON.stringify(results),
          sceneIds.length,
          counts.completed,
          counts.failed,
          counts.different,
          counts.observed,
          counts.done,
          counts.summary,
        ],
      )
      return readRun(tx, owner, id)
    })
  }

  @Post('runs/:id/reviews')
  async review(
    @Actor() user: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = rehearsalReview.safeParse(body)
    if (!parsed.success) throw new BadRequestException('请核对确认内容与业务预期')
    const owner = user.profile.id
    const db = await this.services.connect()
    await requireRehearsalStorage(db.manager)
    return db.transaction(async (tx) => {
      const run = await readRun(tx, owner, id, true)
      await recordReview(tx, run, owner, parsed.data)
      return readRun(tx, owner, id)
    })
  }

  @Post('runs/:id/advance')
  async advance(
    @Actor() user: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = rehearsalAdvance.safeParse(body)
    if (!parsed.success) throw new BadRequestException('请核对版本和推进方式')
    const { version, command } = parsed.data
    const owner = user.profile.id
    const db = await this.services.connect()
    await requireRehearsalStorage(db.manager)
    return db.transaction(async (tx) => {
      const run = await readRun(tx, owner, id, true)
      if (run.done || run.version !== version)
        throw new ConflictException('预演已结束或进度已变化，请重新加载')
      if (command && run.scope !== 'debug')
        throw new BadRequestException('请从单个场景进入高级调试')
      const { completed, failed, different, observed, done, summary } = await advanceBatch(
        run.set,
        run.definitionSnapshot,
        run.results,
        command,
      )
      if (run.priorFullId && run.summary) compareWith(run.set, run.results)
      await tx.query(
        `UPDATE rehearsal_runs SET results=$2,completed=$3,failed=$4,different=$5,
        observed=$6,done=$7,summary=$8,version=version+1 WHERE id=$1`,
        [
          id,
          JSON.stringify(run.results),
          completed,
          failed,
          different,
          observed,
          done,
          summary,
        ],
      )
      return {
        ...run,
        version: version + 1,
        summary: summary ?? null,
        completed,
        failed,
        different,
        observed,
        done,
      }
    })
  }
}
