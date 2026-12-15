import {
  Controller,
  Get,
  Post,
  Put,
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
  async list(@Actor() user: Session) {
    const db = await this.services.connect()
    return db.query(
      `SELECT ${columns} FROM workflows WHERE owner_id=$1 ORDER BY updated_at DESC,id DESC`,
      [user.profile.id],
    )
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
      FROM workflows w JOIN workflow_versions v ON v.workflow_id=w.id AND v.revision=coalesce($3::integer,w.revision)
      WHERE w.owner_id=$1 AND w.id=$2`,
      [user.profile.id, id, revision ?? null],
    )
    if (!row) throw new NotFoundException()
    return row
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
    return db.transaction(async (tx) => {
      const [created] = await tx.query(
        `INSERT INTO workflows(owner_id,title,brief) VALUES($1,$2,$3) RETURNING ${columns}`,
        [user.profile.id, result.data.title, result.data.brief],
      )
      await tx.query(
        "INSERT INTO audit_events(actor_id,action,resource_type,resource_id) VALUES($1,'workflow.created','workflow',$2)",
        [user.profile.id, created.id],
      )
      return appendVersion(tx, created, result.data.document ?? emptyDocument())
    })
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
        `UPDATE workflows SET title=$1,brief=$2,revision=revision+1,updated_at=now() WHERE id=$3 AND owner_id=$4 AND revision=$5 RETURNING ${columns}`,
        [title, brief, id, owner, baseRevision],
      )
      if (!updated.length) {
        const [own] = await tx.query('SELECT id FROM workflows WHERE id=$1 AND owner_id=$2', [
          id,
          owner,
        ])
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
