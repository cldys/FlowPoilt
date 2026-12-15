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
  ServiceUnavailableException,
  NotFoundException,
} from '@nestjs/common'
import { knowledgeUpload, knowledgeQuestion } from '@flowpilot/contracts'
import { retrieve, visibleDocs, RetrievalError } from '@flowpilot/database'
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
      `SELECT id,title,visibility,status,cloud FROM knowledge_docs d WHERE ${visibleDocs} ORDER BY created_at DESC LIMIT 100`,
      [user.profile.id, admin(user)],
    )
    return { canUpload: admin(user), documents, cloudEnabled: !!this.services.retrieval }
  }
  @Post()
  @Needs('admin:manage')
  async upload(@Actor() user: Session, @Body() body: unknown) {
    if (!admin(user)) throw new ForbiddenException()
    const parsed = knowledgeUpload.safeParse(body)
    if (!parsed.success) throw new BadRequestException()
    const doc = parsed.data
    if (doc.cloud && !this.services.retrieval) throw new BadRequestException('未启用百炼检索')
    const db = await this.services.connect()
    return db.transaction(async (tx) => {
      const [row] = await tx.query(
        'INSERT INTO knowledge_docs(owner_id,title,body,visibility,cloud) VALUES($1,$2,$3,$4,$5) RETURNING id,title,visibility,status,cloud',
        [user.profile.id, doc.title, doc.body, doc.visibility, doc.cloud],
      )
      await tx.query(
        "INSERT INTO audit_events(actor_id,action,resource_type,resource_id) VALUES($1,'knowledge.created','knowledge',$2)",
        [user.profile.id, row.id],
      )
      return row
    })
  }
  @Get('calls')
  async calls(@Actor() user: Session) {
    const db = await this.services.connect()
    return db.query(
      `SELECT id,kind,model,provider_id AS "providerId",tokens,elapsed_ms AS "elapsedMs",status,created_at AS "createdAt" FROM knowledge_calls WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 100`,
      [user.profile.id],
    )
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
    try {
      return await retrieve(
        await this.services.connect(),
        user.profile.id,
        admin(user),
        parsed.data.question,
        this.services.retrieval,
      )
    } catch (e) {
      if (e instanceof RetrievalError)
        throw new ServiceUnavailableException('百炼检索暂时不可用')
      throw e
    }
  }
}
