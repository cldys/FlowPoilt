import {
  Controller,
  Get,
  Headers,
  Query,
  Param,
  ParseUUIDPipe,
  Res,
  UseGuards,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common'
import type { Response } from 'express'
import { setTimeout as pause } from 'node:timers/promises'
import { Actor, Needs, SessionGuard, type Session } from './auth'
import { executionFilter } from '@flowpilot/contracts'
import { Services } from './services'

const summary = `e.id,e.workflow_id AS "workflowId",v.title,e.revision,e.event_id AS "eventId",e.user_id AS "userId",
 CASE WHEN e.published_revision IS NULL THEN 'test' ELSE 'published' END AS source,
 e.event->>'orderId' AS "orderId",
 (SELECT count(*)::int FROM demo_actions a WHERE a.execution_id=e.id AND a.kind='coupon' AND a.outcome='已发放') AS issued,
 e.status,e.node_id AS "nodeId",e.reason,e.received,e.version,e.created_at AS "createdAt",e.updated_at AS "updatedAt",e.available_at AS "availableAt"`
const owned = `FROM executions e JOIN workflow_versions v ON v.workflow_id=e.workflow_id AND v.revision=e.revision WHERE e.owner_id=$1`

@Controller('executions')
@UseGuards(SessionGuard)
@Needs('workflow:manage-own')
export class RecordsController {
  constructor(private readonly services: Services) {}
  @Get()
  async list(@Actor() user: Session, @Query() query: unknown) {
    const filters = executionFilter.safeParse(query)
    if (!filters.success) throw new BadRequestException('请检查活动、修订和事件来源')
    const { workflowId, revision, source } = filters.data
    const db = await this.services.connect()
    return db.query(
      `SELECT ${summary} ${owned}
       AND ($2::uuid IS NULL OR e.workflow_id=$2)
       AND ($3::int IS NULL OR e.revision=$3)
       AND ($4::boolean IS NULL OR (e.published_revision IS NOT NULL)=$4)
       ORDER BY e.created_at DESC,e.id DESC LIMIT 100`,
      [user.profile.id, workflowId, revision, source ? source === 'published' : null],
    )
  }
  @Get(':id')
  async detail(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    const db = await this.services.connect()
    return db.transaction('REPEATABLE READ', async (tx) => {
      const [row] = await tx.query(`SELECT ${summary},e.event ${owned} AND e.id=$2`, [
        user.profile.id,
        id,
      ])
      if (!row) throw new NotFoundException()
      const events = await tx.query(
        'SELECT seq,kind,payload,created_at AS "createdAt" FROM execution_events WHERE execution_id=$1 ORDER BY seq',
        [id],
      )
      const steps = await tx.query(
        `SELECT version AS seq,node_id AS "nodeId",node_type AS "nodeType",attempt,status,input,output,port,next_node AS "nextNode",
       action_key AS "actionKey",error,started_at AS "startedAt",finished_at AS "finishedAt" FROM node_executions WHERE execution_id=$1 ORDER BY version`,
        [id],
      )
      const actions = await tx.query(
        `SELECT node_id AS "nodeId",kind,amount,message,template,outcome,action_key AS "actionKey",created_at AS "createdAt",
       (SELECT min(n.version) FROM node_executions n WHERE n.execution_id=a.execution_id
         AND n.action_key=a.action_key AND n.finished_at>=a.created_at) AS seq
       FROM demo_actions a WHERE execution_id=$1 ORDER BY created_at,node_id`,
        [id],
      )
      const [usage] = await tx.query(
        `SELECT count(*)::int AS calls,
         CASE WHEN count(input_tokens)=count(*) THEN coalesce(sum(input_tokens),0)::float8 END AS "inputTokens",
         CASE WHEN count(output_tokens)=count(*) THEN coalesce(sum(output_tokens),0)::float8 END AS "outputTokens"
         FROM ai_calls WHERE execution_id=$1 AND owner_id=$2`,
        [id, user.profile.id],
      )
      return { ...row, events, steps, actions, usage }
    })
  }
  @Get(':id/events')
  async events(
    @Actor() user: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('after') after: string | undefined,
    @Headers('last-event-id') last: string | undefined,
    @Res() res: Response,
  ) {
    const cursor = last ?? after ?? '-1'
    if (!/^(?:-1|\d{1,9})$/.test(cursor)) throw new BadRequestException('事件序号无效')
    let seq = Number(cursor)
    const db = await this.services.connect()
    const [row] = await db.query('SELECT version FROM executions WHERE owner_id=$1 AND id=$2', [
      user.profile.id,
      id,
    ])
    if (!row) throw new NotFoundException()
    if (seq > row.version) throw new BadRequestException('事件序号超出范围')
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders()
    res.write('retry: 1200\n\n')
    let lastWrite = Date.now()
    try {
      while (!res.destroyed && !res.writableEnded) {
        // Recheck the live session and permission on every batch, even during long waits.
        const batch = await db.query(
          `SELECT e.status,e.version,h.seq,h.kind,h.payload,h.created_at AS "createdAt"
         FROM executions e JOIN auth_sessions s ON s.user_id=e.owner_id JOIN users u ON u.id=s.user_id
         LEFT JOIN execution_events h ON h.execution_id=e.id AND h.seq>$3
         WHERE e.id=$1 AND s.id=$2 AND u.active AND s.revoked_at IS NULL AND s.expires_at>now()
         AND EXISTS(SELECT 1 FROM user_roles ur JOIN role_permissions rp USING(role_code)
           WHERE ur.user_id=u.id AND rp.permission_code='workflow:manage-own')
         ORDER BY h.seq LIMIT 100`,
          [id, user.sessionId, seq],
        )
        if (!batch.length) {
          res.write('event: revoked\ndata: {}\n\n')
          break
        }
        for (const event of batch) {
          if (event.seq === null) break
          seq = event.seq
          if (!res.write('id: ' + seq + '\ndata: ' + JSON.stringify(event) + '\n\n')) return
          lastWrite = Date.now()
        }
        if (seq < batch[0].version) continue
        if (['SUCCEEDED', 'CANCELLED', 'FAILED'].includes(batch[0].status)) {
          res.write('event: complete\ndata: {}\n\n')
          break
        }
        if (Date.now() - lastWrite > 12000) {
          res.write(': keep-alive\n\n')
          lastWrite = Date.now()
        }
        await pause(batch[0].status === 'WAITING' ? 1000 : 350)
      }
    } finally {
      res.end()
    }
  }
}
