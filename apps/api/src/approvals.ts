import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common'
import {
  approvalScenes,
  decisionInput,
  type RehearsalResult,
  type RehearsalScene,
  type RehearsalSummary,
  submissionInput,
  validateGraph,
  workflowDocument,
} from '@flowpilot/contracts'
import { Actor, Needs, SessionGuard, type Session } from './auth'
import { Services } from './services'
import { freezeScenes } from './approval-evidence'

const summary = `a.id,a.workflow_id AS "workflowId",a.revision,v.title,a.status,
  a.submitter_id AS "submitterId",s.display_name AS submitter,a.submitted_at AS "submittedAt",
  a.reviewer_id AS "reviewerId",r.display_name AS reviewer,a.decided_at AS "decidedAt",a.comment`
const sources = `FROM approvals a
  JOIN workflow_versions v ON v.workflow_id=a.workflow_id AND v.revision=a.revision
  JOIN users s ON s.id=a.submitter_id LEFT JOIN users r ON r.id=a.reviewer_id`
const visible = `(a.submitter_id=$1 OR $2::boolean)`
const document = (alias: string) =>
  `jsonb_strip_nulls(jsonb_build_object('definition',${alias}.definition,'layout',${alias}.layout,'viewport',${alias}.viewport))`
function access({ profile }: Session) {
  const review = profile.permissions.includes('approval:review')
  if (!review && !profile.permissions.includes('workflow:manage-own'))
    throw new ForbiddenException()
  return [profile.id, review]
}

@Controller()
@UseGuards(SessionGuard)
export class ApprovalController {
  constructor(private readonly services: Services) {}

  @Post('workflows/:id/submissions')
  @Needs('workflow:manage-own')
  async submit(
    @Actor() user: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const input = submissionInput.safeParse(body)
    if (!input.success) throw new BadRequestException('请指定已保存的修订')
    const db = await this.services.connect()
    return db.transaction(async (tx) => {
      const owner = user.profile.id
      const [row] = await tx.query(
        `SELECT v.revision,${document('v')} AS document
        FROM active_workflows w JOIN workflow_versions v ON w.id=v.workflow_id AND w.revision=v.revision
        WHERE w.id=$1 AND w.owner_id=$2 FOR UPDATE OF w,v`,
        [id, owner],
      )
      if (!row) throw new NotFoundException()
      if (input.data.revision !== row.revision) throw new ConflictException('草稿已有新修订')
      const doc = workflowDocument.safeParse(row.document)
      if (!doc.success || validateGraph(doc.data.definition).length)
        throw new BadRequestException('请在画布修复流程后再送审')
      // Submission and decisions hold the same workflow lock. Freeze both from the same row.
      const [match] = await tx.query<
        {
          name: string
          total: number
          createdAt: Date
          summary: RehearsalSummary
          scenes: RehearsalScene[]
          results: RehearsalResult[]
        }[]
      >(
        `SELECT s.name,r.total,r.created_at AS "createdAt",r.summary,s.scenes,r.results
         FROM rehearsal_runs r JOIN rehearsal_sets s ON s.id=r.set_version_id
         WHERE r.workflow_id=$1 AND s.workflow_id=$1 AND r.definition_snapshot=$2
           AND r.scope='full' AND r.done AND r.completed=r.total AND r.summary IS NOT NULL
           AND s.source_definition IS NOT NULL AND r.total=jsonb_array_length(s.scenes)
         ORDER BY r.created_at DESC,r.id DESC LIMIT 1`,
        [id, row.document.definition],
      )
      const report = match
        ? {
            name: match.name,
            scope: 'full',
            total: match.total,
            createdAt: match.createdAt,
            passed: match.summary.passed,
            failed: match.summary.failed,
            risk: match.summary.risk,
            unverified: match.summary.unverified,
            questions: match.summary.questions,
            technical: match.summary.technical,
            errors: match.summary.errors,
            pending: match.summary.pending,
            scenes: freezeScenes(match.scenes, match.results, doc.data.definition),
          }
        : null
      const [created] = await tx.query(
        `
        INSERT INTO approvals(workflow_id,revision,submitter_id,report)
        VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id,revision,status`,
        [id, row.revision, owner, report],
      )
      if (!created) throw new ConflictException('此修订已送审，请另存新修订再提交')
      await tx.query(
        "INSERT INTO audit_events(actor_id,action,resource_type,resource_id) VALUES($1,'approval.submitted','approval',$2)",
        [owner, created.id],
      )
      return created
    })
  }

  @Get('approvals')
  async list(@Actor() user: Session) {
    const db = await this.services.connect()
    return db.query(
      `SELECT ${summary} ${sources} WHERE ${visible}
      ORDER BY (a.status='PENDING') DESC,a.submitted_at DESC,a.id DESC`,
      access(user),
    )
  }

  @Get('approvals/:id')
  async snapshot(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    const db = await this.services.connect()
    const [row] = await db.query(
      `SELECT ${summary},v.brief,${document('v')} AS document,a.report - 'scenes' AS report,
      w.deleted_at IS NOT NULL AS "workflowDeleted",
      (SELECT jsonb_build_object('title',p.title,'brief',p.brief,'revision',p.revision,'document',${document('p')})
        FROM approvals b JOIN workflow_versions p ON b.workflow_id=p.workflow_id AND b.revision=p.revision
        WHERE b.workflow_id=a.workflow_id AND b.revision<a.revision ORDER BY b.revision DESC LIMIT 1) AS previous
      ${sources} JOIN workflows w ON w.id=a.workflow_id WHERE ${visible} AND a.id=$3`,
      [...access(user), id],
    )
    if (!row) throw new NotFoundException()
    return row
  }

  @Get('approvals/:id/scenes')
  async scenes(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    const db = await this.services.connect()
    const [row] = await db.query(
      `SELECT a.report->'scenes' AS scenes FROM approvals a
       WHERE ${visible} AND a.id=$3`,
      [...access(user), id],
    )
    if (!row) throw new NotFoundException()
    return approvalScenes.parse(row)
  }

  @Post('approvals/:id/decision')
  @Needs('approval:review')
  async decide(
    @Actor() user: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const input = decisionInput.safeParse(body)
    if (!input.success) throw new BadRequestException('驳回必须填写理由，意见最多 500 字')
    const db = await this.services.connect()
    const reviewer = user.profile.id
    const { decision, comment } = input.data
    return db.transaction(async (tx) => {
      // Serialize with role revocation, including requests that already passed the session guard.
      const [permission] = await tx.query(
        `SELECT 1 FROM user_roles ur JOIN role_permissions rp USING(role_code)
        WHERE ur.user_id=$1 AND rp.permission_code='approval:review' FOR SHARE OF ur,rp`,
        [reviewer],
      )
      if (!permission) throw new ForbiddenException()
      const [changed] = await tx.query(
        `UPDATE approvals SET status=$1,comment=$2,reviewer_id=$3,decided_at=clock_timestamp()
        WHERE id=$4 AND status='PENDING' AND submitter_id<>$3 RETURNING id,status,revision`,
        [decision, comment, reviewer, id],
      )
      if (!changed.length) {
        const [row] = await tx.query('SELECT submitter_id FROM approvals WHERE id=$1', [id])
        if (!row) throw new NotFoundException()
        if (row.submitter_id === reviewer) throw new ForbiddenException('不能审批本人的申请')
        throw new ConflictException('审批状态已变化，请刷新')
      }
      await tx.query(
        "INSERT INTO audit_events(actor_id,action,resource_type,resource_id) VALUES($1,$2,'approval',$3)",
        [reviewer, decision === 'APPROVED' ? 'approval.approved' : 'approval.rejected', id],
      )
      return changed[0]
    })
  }

  @Get('approvers')
  @Needs('admin:manage')
  async approvers() {
    const db = await this.services.connect()
    return db.query(
      "SELECT id,display_name AS name FROM users JOIN user_roles ON user_id=id WHERE role_code='approver' ORDER BY display_name,id",
    )
  }

  @Post('approvers/:id/revoke')
  @Needs('admin:manage')
  async revoke(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    const db = await this.services.connect()
    return db.transaction(async (tx) => {
      const [, count] = await tx.query(
        "DELETE FROM user_roles WHERE user_id=$1 AND role_code='approver'",
        [id],
      )
      if (!count) throw new NotFoundException()
      await tx.query(
        "INSERT INTO audit_events(actor_id,action,resource_type,resource_id) VALUES($1,'approval.revoked','user',$2)",
        [user.profile.id, id],
      )
      return { id }
    })
  }
}
