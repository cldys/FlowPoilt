import {
  Controller,
  UseGuards,
  Body,
  Get,
  Post,
  Param,
  ParseUUIDPipe,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common'
import { knowledgeUpload, knowledgeQuestion } from '@flowpilot/contracts'
import { retrieve, visibleDocs } from '@flowpilot/database'
import { Actor, Needs, SessionGuard, type Session } from './auth'
import { Services } from './services'

const admin = (user: Session) => user.profile.permissions.includes('admin:manage')
@Controller('knowledge')
@UseGuards(SessionGuard)
@Needs('workflow:manage-own')
export class KnowledgeController {
  constructor(private readonly services: Services) {}
  @Get()
  async list(@Actor() user: Session) {
    const db = await this.services.connect()
    const documents = await db.query(
      `SELECT id,title,visibility,status FROM knowledge_docs d WHERE ${visibleDocs} ORDER BY created_at DESC LIMIT 100`,
      [user.profile.id, admin(user)],
    )
    return { canUpload: admin(user), documents }
  }
  @Post()
  @Needs('admin:manage')
  async upload(@Actor() user: Session, @Body() body: unknown) {
    if (!admin(user)) throw new ForbiddenException()
    const parsed = knowledgeUpload.safeParse(body)
    if (!parsed.success) throw new BadRequestException()
    const doc = parsed.data
    const db = await this.services.connect()
    return db.transaction(async (tx) => {
      const [row] = await tx.query(
        'INSERT INTO knowledge_docs(owner_id,title,body,visibility) VALUES($1,$2,$3,$4) RETURNING id,title,visibility,status',
        [user.profile.id, doc.title, doc.body, doc.visibility],
      )
      await tx.query(
        "INSERT INTO audit_events(actor_id,action,resource_type,resource_id) VALUES($1,'knowledge.created','knowledge',$2)",
        [user.profile.id, row.id],
      )
      return row
    })
  }
  @Get(':id')
  async read(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    const db = await this.services.connect()
    const [doc] = await db.query(
      `SELECT id,title,body,visibility,status FROM knowledge_docs d WHERE ${visibleDocs} AND d.id=$3`,
      [user.profile.id, admin(user), id],
    )
    if (!doc) throw new NotFoundException()
    return doc
  }
  @Post('search')
  async search(@Actor() user: Session, @Body() body: unknown) {
    const parsed = knowledgeQuestion.safeParse(body)
    if (!parsed.success) throw new BadRequestException()
    return retrieve(
      await this.services.connect(),
      user.profile.id,
      admin(user),
      parsed.data.question,
    )
  }
}
