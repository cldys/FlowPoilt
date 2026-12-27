import {
  Controller,
  UseGuards,
  Body,
  Get,
  Delete,
  HttpCode,
  Post,
  Param,
  ParseUUIDPipe,
  BadRequestException,
  UploadedFiles,
  ForbiddenException,
  ServiceUnavailableException,
  NotFoundException,
} from '@nestjs/common'
import { knowledgeAsk, knowledgeDelete, knowledgeQuestion } from '@flowpilot/contracts'
import { askKnowledge, conversation, deleteConversation } from './knowledge-sessions'
import { retrieve, visibleDocs, RetrievalError } from '@flowpilot/database'
import { Actor, Needs, SessionGuard, type Session } from './auth'
import { ImportFiles, importDocuments, manageDocuments, type Upload } from './knowledge-import'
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
      `SELECT id,title,visibility,status,cloud,created_at AS "createdAt",batch_id AS "batchId",
        replaces_id AS "replacesId",error FROM knowledge_docs d WHERE ${visibleDocs} ORDER BY created_at DESC,id`,
      [user.profile.id, admin(user)],
    )
    return { canUpload: admin(user), documents, cloudEnabled: !!this.services.retrieval }
  }
  private ensureManager(user: Session) {
    if (!admin(user) || !user.profile.permissions.includes('workflow:manage-own'))
      throw new ForbiddenException()
    return user.profile.id
  }

  @Post('imports/preview')
  @Needs('admin:manage')
  @ImportFiles()
  async preview(@Actor() user: Session, @UploadedFiles() files: Upload[]) {
    const actor = this.ensureManager(user)
    if (!this.services.retrieval) throw new BadRequestException('未启用百炼检索。')
    return importDocuments(await this.services.connect(), actor, files)
  }

  @Post('imports')
  @Needs('admin:manage')
  @ImportFiles()
  async upload(
    @Actor() user: Session,
    @UploadedFiles() files: Upload[],
    @Body('token') token: unknown,
  ) {
    const actor = this.ensureManager(user)
    if (!this.services.retrieval) throw new BadRequestException('未启用百炼检索。')
    if (typeof token !== 'string' || !token)
      throw new BadRequestException('请先预览文档并确认导入。')
    return importDocuments(await this.services.connect(), actor, files, token)
  }

  @Delete(':id')
  @HttpCode(204)
  @Needs('admin:manage')
  async deleteDocument(
    @Actor() user: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const expected = knowledgeDelete.safeParse(body)
    if (!expected.success) throw new BadRequestException('请重新确认要删除的版本。')
    return manageDocuments(
      await this.services.connect(),
      this.ensureManager(user),
      id,
      expected.data,
      !!this.services.retrieval,
    )
  }

  @Post(':id/retry')
  @HttpCode(204)
  @Needs('admin:manage')
  async retry(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    return manageDocuments(
      await this.services.connect(),
      this.ensureManager(user),
      id,
      'retry',
      !!this.services.retrieval,
    )
  }

  @Post('imports/:id/retry')
  @HttpCode(204)
  @Needs('admin:manage')
  async retryBatch(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    return manageDocuments(
      await this.services.connect(),
      this.ensureManager(user),
      id,
      'retryBatch',
      !!this.services.retrieval,
    )
  }

  @Get('calls')
  async calls(@Actor() user: Session) {
    const db = await this.services.connect()
    return db.query(
      `SELECT id,kind,model,provider_id AS "providerId",tokens,elapsed_ms AS "elapsedMs",status,created_at AS "createdAt" FROM knowledge_calls WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 100`,
      [user.profile.id],
    )
  }
  @Get('sessions')
  async sessions(@Actor() user: Session) {
    const db = await this.services.connect()
    return db.query(
      `SELECT session_id AS id, max(question) FILTER (WHERE position=1) AS title,
         max(created_at) AS "updatedAt"
       FROM knowledge_turns WHERE owner_id=$1 GROUP BY session_id ORDER BY "updatedAt" DESC`,
      [user.profile.id],
    )
  }
  @Get('sessions/:id')
  async history(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    return conversation(await this.services.connect(), user.profile.id, admin(user), id)
  }
  @Delete('sessions/:id')
  @HttpCode(204)
  async remove(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    return deleteConversation(await this.services.connect(), user.profile.id, id)
  }
  @Post('ask')
  async ask(@Actor() user: Session, @Body() body: unknown) {
    const parsed = knowledgeAsk.safeParse(body)
    if (!parsed.success) throw new BadRequestException()
    try {
      return await askKnowledge(
        await this.services.connect(),
        user.profile.id,
        admin(user),
        parsed.data,
        this.services.retrieval,
      )
    } catch (e) {
      if (e instanceof RetrievalError)
        throw new ServiceUnavailableException('百炼检索暂时不可用')
      throw e
    }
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
