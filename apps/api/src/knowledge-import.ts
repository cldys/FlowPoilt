import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BadRequestException,
  type CallHandler,
  ConflictException,
  ForbiddenException,
  type ExecutionContext,
  Logger,
  type NestInterceptor,
  NotFoundException,
  UseInterceptors,
} from '@nestjs/common'
import { FilesInterceptor } from '@nestjs/platform-express'
import type { KnowledgeDelete, KnowledgeDoc, KnowledgePreview } from '@flowpilot/contracts'
import { retainsKnowledgeAccess, visibleDocs } from '@flowpilot/database'
import { finalize } from 'rxjs'
import type { DataSource, EntityManager } from 'typeorm'
import { readKnowledgeFiles, type Source } from './knowledge-files'

type UploadRequest = { uploadDirectory: string }
export type Upload = { originalname: string; path: string }

// Multipart files use a private directory per request, even if parsing or validation fails.
class UploadDirectory implements NestInterceptor {
  async intercept(context: ExecutionContext, next: CallHandler) {
    const dir = await mkdtemp(join(tmpdir(), 'flowpilot-upload-'))
    context.switchToHttp().getRequest<UploadRequest>().uploadDirectory = dir
    return next.handle().pipe(
      finalize(() => {
        void rm(dir, { recursive: true, force: true }).catch(() =>
          Logger.warn('无法清理知识库上传临时目录'),
        )
      }),
    )
  }
}

export const ImportFiles = () =>
  UseInterceptors(
    UploadDirectory,
    FilesInterceptor('files', 200, {
      defParamCharset: 'utf8',
      dest: (req: UploadRequest, _file: unknown, done: (err: null, path: string) => void) =>
        done(null, req.uploadDirectory),
      limits: { files: 200, fields: 1, fieldSize: 128 },
    }),
  )

type Version = Pick<KnowledgeDoc, 'id' | 'status' | 'replacesId'> & {
  path: string
  digest: string
}

// Compare only public documents. A private namesake must never leak through a preview.
async function compare(
  tx: EntityManager,
  actor: string,
  { sources, rejected }: Awaited<ReturnType<typeof readKnowledgeFiles>>,
) {
  const existing: Version[] = await tx.query(
    `SELECT id, title AS path, status, replaces_id AS "replacesId",
      encode(sha256(convert_to(body,'UTF8')),'hex') AS digest
     FROM knowledge_docs WHERE visibility='public' AND title=ANY($1::text[])`,
    [sources.map((d) => d.path)],
  )
  const preview: KnowledgePreview = {
    token: '',
    added: [],
    replaced: [],
    skipped: [],
    rejected,
  }
  const changes: { source: Source; previous?: string; failed?: string }[] = []
  const fingerprint = createHash('sha256').update(actor).update(JSON.stringify(rejected))
  for (const source of sources) {
    const { path, title, digest } = source
    const matches = existing.filter((d) => d.path === path)
    const current = matches.find((d) => d.status === 'ready')
    const task = matches.find((d) => d.status !== 'ready')
    if (
      matches.length > Number(!!current) + Number(!!task) ||
      (task && task.replacesId !== (current?.id ?? null))
    ) {
      throw new ConflictException('存在多份同名文档，请先处理重名后重新选择文件。')
    }
    fingerprint.update(JSON.stringify([path, digest, current?.id, task?.id, task?.status]))
    if (task && task.status !== 'failed' && task.digest !== digest) {
      throw new ConflictException('同名文档正在处理中，请完成或删除任务后重新选择文件。')
    }
    if (current?.digest === digest || task?.digest === digest) {
      preview.skipped.push(title)
      continue
    }
    if (current || task) preview.replaced.push(title)
    else preview.added.push(title)
    changes.push({ source, previous: current?.id, failed: task?.id })
  }
  preview.token = fingerprint.digest('hex')
  return { preview, changes }
}

async function audit(tx: EntityManager, actor: string, action: string, ids: string[]) {
  await tx.query(
    `INSERT INTO audit_events(actor_id,action,resource_type,resource_id)
     SELECT $1,$2,'knowledge',unnest($3::uuid[])`,
    [actor, action, ids],
  )
}

async function checkManager(tx: EntityManager, actor: string) {
  if (!(await retainsKnowledgeAccess(tx, actor, true))) throw new ForbiddenException()
}

export async function importDocuments(
  db: DataSource,
  actor: string,
  files: Upload[],
  token?: string,
) {
  const batch = await readKnowledgeFiles(files)
  if (token === undefined) {
    await checkManager(db.manager, actor)
    const { preview } = await compare(db.manager, actor, batch)
    // Advisory only. A different path never changes the version being replaced.
    const existing: { path: string; digest: string }[] = await db.query(
      `SELECT title AS path,digest FROM (
        SELECT title,encode(sha256(convert_to(body,'UTF8')),'hex') AS digest
        FROM knowledge_docs WHERE visibility='public'
      ) d WHERE digest=ANY($1::text[])`,
      [batch.sources.map((d) => d.digest)],
    )
    const candidates = [...existing, ...batch.sources]
    const duplicates = batch.sources.filter((d) =>
      candidates.some((c) => c.path !== d.path && c.digest === d.digest),
    )
    if (duplicates.length) preview.duplicates = duplicates.map((d) => d.title)
    return preview
  }
  return db.transaction(async (tx) => {
    // Serialize confirmations, deletion and promotion. A stale preview never authorizes a new target.
    await tx.query('SELECT pg_advisory_xact_lock(157229,0)')
    await checkManager(tx, actor)
    const { preview, changes } = await compare(tx, actor, batch)
    if (preview.token !== token)
      throw new ConflictException('文件或文档版本已变化，请重新预览。')
    if (!changes.length) return { batchId: null }
    const batchId = randomUUID()
    const ids: string[] = []
    for (const { source, previous, failed } of changes) {
      if (failed)
        await tx.query("DELETE FROM knowledge_docs WHERE id=$1 AND status='failed'", [failed])
      const id = randomUUID()
      await tx.query(
        `INSERT INTO knowledge_docs(id, owner_id, title, body, visibility, cloud, batch_id, replaces_id)
         VALUES($1,$2,$3,$4,'public',true,$5,$6)`,
        [id, actor, source.path, await source.read(), batchId, previous ?? null],
      )
      ids.push(id)
    }
    await checkManager(tx, actor)
    await audit(tx, actor, 'knowledge.created', ids)
    return { batchId }
  })
}

export async function manageDocuments(
  db: DataSource,
  actor: string,
  id: string,
  action: KnowledgeDelete | 'retry' | 'retryBatch',
  cloudEnabled: boolean,
) {
  await db.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(157229,0)')
    await checkManager(tx, actor)
    const docs: (Pick<KnowledgeDoc, 'id' | 'status' | 'cloud'> & KnowledgeDelete)[] =
      await tx.query(
        `SELECT d.id,d.status,d.cloud,d.replaces_id AS "replacesId",
        (SELECT id FROM knowledge_docs WHERE replaces_id=d.id) AS "candidateId"
        FROM knowledge_docs d WHERE ${visibleDocs} AND
       ${action === 'retryBatch' ? "d.batch_id=$3 AND d.status='failed'" : 'd.id=$3'} FOR UPDATE`,
        [actor, true, id],
      )
    const [current] = docs
    if (!current) throw new NotFoundException('文档不存在或没有可重试的任务。')
    const ids = docs.map((d) => d.id)
    if (typeof action === 'object') {
      if (
        current.replacesId !== action.replacesId ||
        current.candidateId !== action.candidateId
      )
        throw new ConflictException('文档版本已变化，请核对列表后重新确认删除。')
      await tx.query('DELETE FROM knowledge_docs WHERE id=$1', [id])
      await audit(tx, actor, 'knowledge.deleted', ids)
    } else {
      if (docs.some((d) => d.status !== 'failed'))
        throw new ConflictException('只能重试失败的文档。')
      if (!cloudEnabled && docs.some((d) => d.cloud))
        throw new BadRequestException('未启用百炼检索。')
      await tx.query(
        "UPDATE knowledge_docs SET status='pending',error=NULL WHERE id=ANY($1::uuid[])",
        [ids],
      )
      await audit(tx, actor, 'knowledge.retried', ids)
    }
  })
}
