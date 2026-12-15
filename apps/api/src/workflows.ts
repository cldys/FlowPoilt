import {
  Controller,
  Get,
  Post,
  Put,
  Param,
  Body,
  UseGuards,
  ParseUUIDPipe,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common'
import { draftInput, draftUpdate } from '@flowpilot/contracts'
import { Services } from './services'
import { Actor, Needs, SessionGuard, type Session } from './auth'

const columns = 'id, title, brief, revision, updated_at AS "updatedAt"'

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
    const db = await this.services.connect()
    const [row] = await db.query(
      `SELECT ${columns} FROM workflows WHERE owner_id=$1 AND id=$2`,
      [user.profile.id, id],
    )
    if (!row) throw new NotFoundException()
    return row
  }

  @Post()
  async create(@Actor() user: Session, @Body() body: unknown) {
    const result = draftInput.safeParse(body)
    if (!result.success) throw new BadRequestException('请检查草稿名称和活动规则')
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
      return created
    })
  }

  @Put(':id/draft')
  async update(
    @Actor() user: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const result = draftUpdate.safeParse(body)
    if (!result.success) throw new BadRequestException('请检查草稿内容及版本')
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
      return updated[0]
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
