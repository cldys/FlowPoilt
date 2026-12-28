import {
  Controller,
  Delete,
  Get,
  Post,
  Put,
  Query,
  Param,
  Body,
  UseGuards,
  ParseUUIDPipe,
  ParseIntPipe,
  HttpCode,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common'
import {
  releaseInput,
  submissionInput,
  restoreInput,
  timelineCursor,
  timelinePageSize,
  draftCreate,
  draftUpdate,
  workflowDocument,
  emptyDocument,
  validateGraph,
  type WorkflowDocument,
} from '@flowpilot/contracts'
import type { EntityManager } from 'typeorm'
import { Services } from './services'
import { Actor, Needs, SessionGuard, type Session } from './auth'

const deletable = `w.published_revision IS NULL AND NOT EXISTS (
  SELECT 1 FROM approvals pending WHERE pending.workflow_id=w.id AND pending.status='PENDING'
)`
const columns = 'id, title, brief, revision, updated_at AS "updatedAt"'
const documentColumns =
  "jsonb_build_object('definition',definition,'layout',layout) || CASE WHEN viewport IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('viewport',viewport) END AS document"

async function appendVersion(
  tx: EntityManager,
  row: { id: string; revision: number; title: string; brief: string },
  doc?: WorkflowDocument,
) {
  const values = [row.id, row.revision, row.title, row.brief]
  const insert =
    'INSERT INTO workflow_versions(workflow_id,revision,title,brief,definition,layout,viewport) '
  if (doc) {
    await tx.query(insert + 'VALUES($1,$2,$3,$4,$5,$6,$7)', [
      ...values,
      doc.definition,
      doc.layout,
      doc.viewport ?? null,
    ])
    return { ...row, document: doc }
  }
  // Metadata-only edits must inherit the entire previous revision without reinterpreting its schema.
  const [previous] = await tx.query(
    insert +
      `SELECT $1,$2,$3,$4,definition,layout,viewport FROM workflow_versions WHERE workflow_id=$1 AND revision=$2::integer-1 RETURNING ${documentColumns}`,
    values,
  )
  if (!previous) throw new ConflictException('无法读取上个修订')
  return { ...row, document: previous.document }
}
export async function createDraft(
  tx: EntityManager,
  owner: string,
  data: { title: string; brief: string; document?: WorkflowDocument },
) {
  const [created] = await tx.query(
    `INSERT INTO workflows(owner_id,title,brief) VALUES($1,$2,$3) RETURNING ${columns}`,
    [owner, data.title, data.brief],
  )
  await tx.query(
    "INSERT INTO audit_events(actor_id,action,resource_type,resource_id) VALUES($1,'workflow.created','workflow',$2)",
    [owner, created.id],
  )
  return appendVersion(tx, created, data.document ?? emptyDocument())
}
function invalid(issues: readonly { path: PropertyKey[]; message: string }[]) {
  return new BadRequestException({
    message: '请检查草稿字段',
    issues: issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
  })
}

@Controller('workflows')
@UseGuards(SessionGuard)
@Needs('workflow:manage-own')
export class WorkflowController {
  constructor(private readonly services: Services) {}

  @Get()
  async list(
    @Actor() user: Session,
    @Query('includeStatus') includeStatus?: string,
    @Query('includeActions') includeActions?: string,
  ) {
    const db = await this.services.connect()
    // Older clients reject unknown fields in the list response.
    const statusColumn =
      includeStatus === '1'
        ? `CASE WHEN w.revision = w.published_revision THEN 'PUBLISHED'
                ELSE COALESCE(a.status, 'DRAFT') END AS "revisionStatus",`
        : ''
    const actionsColumn = includeActions === '1' ? `${deletable} AS "canDelete",` : ''
    return db.query(
      `SELECT w.id, w.title, w.brief, w.revision, w.updated_at AS "updatedAt",
              ${statusColumn} ${actionsColumn}
              w.published_revision AS "publishedRevision", v.title AS "publishedTitle"
       FROM active_workflows w
       LEFT JOIN approvals a ON a.workflow_id = w.id AND a.revision = w.revision
       LEFT JOIN workflow_versions v ON v.workflow_id = w.id AND v.revision = w.published_revision
       WHERE w.owner_id = $1 ORDER BY w.updated_at DESC, w.id DESC`,
      [user.profile.id],
    )
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(
    @Actor() user: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const input = submissionInput.safeParse(body)
    if (!input.success) throw new BadRequestException('请指定要删除的活动修订')
    const owner = user.profile.id
    const db = await this.services.connect()
    await db.transaction(async (tx) => {
      const [row] = await tx.query(
        'SELECT revision FROM active_workflows WHERE id=$1 AND owner_id=$2 FOR UPDATE',
        [id, owner],
      )
      if (!row) throw new NotFoundException()
      if (row.revision !== input.data.revision)
        throw new ConflictException('活动已修改，请刷新')
      // A concurrent submission may commit while we wait for the workflow lock.
      // Check all pending revisions in a fresh statement after acquiring it.
      const [, count] = await tx.query(
        `UPDATE workflows w SET deleted_at=clock_timestamp() WHERE w.id=$1 AND ${deletable}`,
        [id],
      )
      if (!count) throw new ConflictException('活动有待审批或生效中的版本，无法删除')
      await tx.query(
        "INSERT INTO audit_events(actor_id,action,resource_type,resource_id) VALUES($1,'workflow.deleted','workflow',$2)",
        [owner, id],
      )
    })
  }

  @Get(':id')
  async read(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    return this.detail(user, id)
  }

  @Get(':id/versions/:revision')
  async version(
    @Actor() user: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('revision', ParseIntPipe) revision: number,
  ) {
    return this.detail(user, id, revision)
  }

  private async detail(user: Session, id: string, revision?: number) {
    const db = await this.services.connect()
    const [row] = await db.query(
      `SELECT w.id,v.title,v.brief,v.revision,v.created_at AS "updatedAt",${documentColumns}
      FROM active_workflows w JOIN workflow_versions v ON v.workflow_id=w.id AND v.revision=coalesce($3::integer,w.revision)
      WHERE w.owner_id=$1 AND w.id=$2`,
      [user.profile.id, id, revision ?? null],
    )
    if (!row) throw new NotFoundException()
    return row
  }

  @Get(':id/timeline')
  async timeline(
    @Actor() user: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('before') before?: string,
  ) {
    const cursor = timelineCursor.optional().safeParse(before)
    if (!cursor.success) throw new BadRequestException('时间线游标无效')
    const db = await this.services.connect()
    // A draft snapshot and its audit share the transaction's now(). Missing or
    // ambiguous matches must never inherit the workflow's current revision.
    const rows = await db.query(
      `SELECT e.id, e.action, COALESCE(u.display_name, '未知用户') AS actor,
        e.occurred_at AS "createdAt",
        CASE WHEN NOT e.saved THEN e.approval_revision
             WHEN e.saves_at_time = 1 THEN (
               SELECT min(v.revision) FROM workflow_versions v
               WHERE v.workflow_id=w.id AND v.created_at=e.created_at HAVING count(*)=1
             ) END AS revision,
        CASE WHEN e.action='workflow.restored' THEN e.approval_revision END AS "sourceRevision",
        CASE WHEN e.action IN ('approval.approved','approval.rejected')
          THEN NULLIF(e.comment,'') END AS comment
       FROM active_workflows w
       LEFT JOIN LATERAL (
         WITH history AS (
           SELECT event.id, event.action, event.actor_id, event.created_at,
             a.revision AS approval_revision, a.comment,
             event.action IN ('workflow.created','workflow.updated','workflow.restored') AS saved,
             COALESCE(CASE event.action
               WHEN 'approval.submitted' THEN a.submitted_at
               WHEN 'approval.approved' THEN a.decided_at
               WHEN 'approval.rejected' THEN a.decided_at
               WHEN 'workflow.published' THEN l.published_at
             END, event.created_at) AS occurred_at
           FROM audit_events event
           LEFT JOIN approvals a ON event.resource_type='approval'
             AND a.id=event.resource_id AND a.workflow_id=w.id
           LEFT JOIN releases l ON event.action='workflow.published'
             AND l.workflow_id=w.id AND l.revision=a.revision
           WHERE (event.resource_type='workflow' AND event.resource_id=w.id
                    AND event.action IN ('workflow.created','workflow.updated'))
              OR (a.id IS NOT NULL AND event.action IN (
                    'approval.submitted','approval.approved','approval.rejected',
                    'workflow.published','workflow.restored'))
         ), counted AS (
           SELECT *, count(*) FILTER (WHERE saved) OVER (PARTITION BY created_at) AS saves_at_time
           FROM history
         )
         SELECT * FROM counted
         WHERE $3::bigint IS NULL OR (occurred_at,id) <
           (SELECT occurred_at,id FROM history WHERE id=$3)
         ORDER BY occurred_at DESC, id DESC LIMIT $4
       ) e ON true
       LEFT JOIN users u ON u.id=e.actor_id
       WHERE w.id=$1 AND w.owner_id=$2 ORDER BY e.occurred_at DESC, e.id DESC`,
      [id, user.profile.id, cursor.data ?? null, timelinePageSize + 1],
    )
    if (!rows.length) throw new NotFoundException()
    const items = rows[0].id ? rows.slice(0, timelinePageSize) : []
    return { items, nextCursor: rows.length > timelinePageSize ? items.at(-1).id : null }
  }

  @Get(':id/releases')
  async history(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    const db = await this.services.connect()
    const rows = await db.query(
      `SELECT l.revision,v.title,l.published_at AS "publishedAt",
      w.published_revision=l.revision AS current,a.id AS "approvalId",p.display_name AS publisher,r.display_name AS reviewer
      FROM active_workflows w LEFT JOIN releases l ON l.workflow_id=w.id
      LEFT JOIN workflow_versions v ON v.workflow_id=l.workflow_id AND v.revision=l.revision
      LEFT JOIN approvals a ON a.workflow_id=l.workflow_id AND a.revision=l.revision
      LEFT JOIN users p ON p.id=l.publisher_id LEFT JOIN users r ON r.id=a.reviewer_id
      WHERE w.id=$1 AND w.owner_id=$2 ORDER BY l.revision DESC`,
      [id, user.profile.id],
    )
    if (!rows.length) throw new NotFoundException()
    return rows[0].revision ? rows : []
  }

  @Post(':id/releases')
  async publish(
    @Actor() user: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = releaseInput.safeParse(body)
    if (!parsed.success) throw new BadRequestException('请指定修订和审批申请')
    const { revision, approvalId } = parsed.data
    const owner = user.profile.id
    const db = await this.services.connect()
    return db.transaction(async (tx) => {
      const [w] = await tx.query(
        'SELECT published_revision FROM active_workflows WHERE id=$1 AND owner_id=$2 FOR UPDATE',
        [id, owner],
      )
      if (!w) throw new NotFoundException()
      if (w.published_revision >= revision)
        throw new ConflictException('发布指针已变化，回退请恢复新草稿')
      const [release] = await tx.query(
        `INSERT INTO releases(workflow_id,revision,publisher_id)
        SELECT workflow_id,revision,submitter_id FROM approvals
        WHERE workflow_id=$1 AND revision=$2 AND id=$3 AND status='APPROVED' AND submitter_id=$4
        RETURNING revision,published_at AS "publishedAt"`,
        [id, revision, approvalId, owner],
      )
      if (!release) throw new ConflictException('该修订尚未通过指定审批')
      await tx.query('UPDATE active_workflows SET published_revision=$2 WHERE id=$1', [
        id,
        revision,
      ])
      await tx.query(
        "INSERT INTO audit_events(actor_id,action,resource_type,resource_id) VALUES($1,'workflow.published','approval',$2)",
        [owner, approvalId],
      )
      return release
    })
  }

  @Post(':id/restore')
  async restore(
    @Actor() user: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = restoreInput.safeParse(body)
    if (!parsed.success) throw new BadRequestException('请选择已发布修订和当前草稿版本')
    const { revision, baseRevision } = parsed.data
    const owner = user.profile.id
    const db = await this.services.connect()
    return db.transaction(async (tx) => {
      const [w] = await tx.query(
        'SELECT revision FROM active_workflows WHERE id=$1 AND owner_id=$2 FOR UPDATE',
        [id, owner],
      )
      if (!w) throw new NotFoundException()
      if (baseRevision !== w.revision) throw new ConflictException('草稿已修改，请刷新')
      const [snapshot] = await tx.query(
        `SELECT title,brief,${documentColumns},a.id
        FROM releases l JOIN workflow_versions v USING(workflow_id,revision)
        JOIN approvals a USING(workflow_id,revision) WHERE l.workflow_id=$1 AND l.revision=$2`,
        [id, revision],
      )
      if (!snapshot) throw new NotFoundException()
      const [[row]] = await tx.query(
        `UPDATE active_workflows SET title=$2,brief=$3,revision=revision+1,updated_at=now()
        WHERE id=$1 RETURNING ${columns}`,
        [id, snapshot.title, snapshot.brief],
      )
      await tx.query(
        "INSERT INTO audit_events(actor_id,action,resource_type,resource_id) VALUES($1,'workflow.restored','approval',$2)",
        [owner, snapshot.id],
      )
      return appendVersion(tx, row, snapshot.document)
    })
  }

  @Post(':id/validate')
  @HttpCode(200)
  async validate(
    @Actor() user: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    await this.detail(user, id)
    const result = workflowDocument.safeParse(body)
    if (!result.success) throw invalid(result.error.issues)
    const issues = validateGraph(result.data.definition)
    return { valid: !issues.length, issues }
  }

  @Post()
  async create(@Actor() user: Session, @Body() body: unknown) {
    const result = draftCreate.safeParse(body)
    if (!result.success) throw invalid(result.error.issues)
    const db = await this.services.connect()
    return db.transaction((tx) => createDraft(tx, user.profile.id, result.data))
  }

  @Put(':id/draft')
  async update(
    @Actor() user: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const result = draftUpdate.safeParse(body)
    if (!result.success) throw invalid(result.error.issues)
    const db = await this.services.connect()
    const { title, brief, baseRevision } = result.data
    return db.transaction(async (tx) => {
      const owner = user.profile.id
      const [updated] = await tx.query(
        `UPDATE active_workflows SET title=$1,brief=$2,revision=revision+1,updated_at=now() WHERE id=$3 AND owner_id=$4 AND revision=$5 RETURNING ${columns}`,
        [title, brief, id, owner, baseRevision],
      )
      if (!updated.length) {
        const [own] = await tx.query(
          'SELECT id FROM active_workflows WHERE id=$1 AND owner_id=$2',
          [id, owner],
        )
        if (!own) throw new NotFoundException()
        throw new ConflictException('当前草稿已有新版本')
      }
      await tx.query(
        "INSERT INTO audit_events(actor_id,action,resource_type,resource_id) VALUES($1,'workflow.updated','workflow',$2)",
        [owner, id],
      )
      return appendVersion(tx, updated[0], result.data.document)
    })
  }
}

@Controller('me/activity')
@UseGuards(SessionGuard)
export class ActivityController {
  constructor(private readonly services: Services) {}
  @Get()
  async list(@Actor() user: Session) {
    const db = await this.services.connect()
    return db.query(
      `SELECT e.action, e.resource_id AS "resourceId", e.created_at AS "createdAt", w.title
     FROM audit_events e
     LEFT JOIN workflows w ON e.resource_type='workflow' AND w.id=e.resource_id AND w.owner_id=e.actor_id
     WHERE e.actor_id=$1 ORDER BY e.created_at DESC,e.id DESC LIMIT 50`,
      [user.profile.id],
    )
  }
}
