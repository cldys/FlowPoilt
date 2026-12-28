import {
  Body,
  BadRequestException,
  Controller,
  ConflictException,
  Param,
  ParseUUIDPipe,
  Get,
  NotFoundException,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common'
import {
  manualInput,
  publishedInput,
  type PublishedEvent,
  eventInput,
  inventoryInput,
  customerInput,
  demoOrder,
  type RuntimeEvent,
} from '@flowpilot/contracts'
import {
  EngineError,
  startExecution,
  RuntimeInputError,
  recordOrder,
  controlExecution,
} from '@flowpilot/database'
import { fiveOrders } from './examples'
import { Services } from './services'
import { Actor, Needs, SessionGuard, type Session } from './auth'

@Controller()
@UseGuards(SessionGuard)
@Needs('workflow:manage-own')
export class RuntimeController {
  constructor(private readonly services: Services) {}
  @Post('executions/:id/cancel')
  cancel(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    return this.control(user, id, 'cancel')
  }
  @Post('executions/:id/resume')
  resume(@Actor() user: Session, @Param('id', ParseUUIDPipe) id: string) {
    return this.control(user, id, 'resume')
  }
  private async control(user: Session, id: string, action: 'cancel' | 'resume') {
    const result = await controlExecution(
      await this.services.connect(),
      user.profile.id,
      id,
      action,
    )
    if (result === null) throw new NotFoundException()
    if (!result) throw new ConflictException('执行状态已变化')
    return result
  }
  @Post('published-events')
  published(@Actor() user: Session, @Body() body: unknown) {
    const parsed = publishedInput.safeParse(body)
    if (!parsed.success) throw new BadRequestException('发布事件不接收指定修订或故障设置')
    return this.start(user, parsed.data)
  }
  @Post('events')
  events(@Actor() user: Session, @Body() body: unknown) {
    const parsed = eventInput.safeParse(body)
    if (!parsed.success) throw new BadRequestException('请检查事件、测试用户和修订')
    return this.start(user, parsed.data)
  }
  @Post('executions')
  manual(@Actor() user: Session, @Body() body: unknown) {
    const parsed = manualInput.safeParse(body)
    if (!parsed.success) throw new BadRequestException('请检查手动触发参数')
    return this.start(user, parsed.data)
  }
  private async start(user: Session, event: RuntimeEvent | PublishedEvent) {
    try {
      const run = await startExecution(await this.services.connect(), user.profile.id, event)
      if (!run) throw new NotFoundException()
      return run
    } catch (e) {
      if (e instanceof RuntimeInputError) throw new BadRequestException(e.message)
      if (e instanceof EngineError)
        throw new BadRequestException({ message: '流程校验失败', issues: e.problems })
      throw e
    }
  }
  @Get('demo/payment-examples')
  examples() {
    return fiveOrders().events
  }
  @Get('demo')
  async demo(@Actor() user: Session) {
    const db = await this.services.connect()
    const params = [user.profile.id]
    const customers = await db.query(
      `SELECT user_id AS "userId",name,is_member AS "isMember",level,points::float8 AS points
      FROM demo_customers WHERE owner_id=$1 ORDER BY user_id`,
      params,
    )
    const inventory = await db.query(
      `SELECT workflow_id AS "workflowId",template,remaining FROM demo_inventory
     JOIN active_workflows w ON w.id=workflow_id WHERE w.owner_id=$1`,
      params,
    )
    return { customers, inventory }
  }
  @Put('demo/customers')
  async customer(@Actor() user: Session, @Body() body: unknown) {
    const parsed = customerInput.safeParse(body)
    if (!parsed.success) throw new BadRequestException()
    const { userId, name, isMember, level, lastLogin } = parsed.data
    const db = await this.services.connect()
    await db.query(
      `INSERT INTO demo_customers(owner_id,user_id,name,is_member,level,last_login)
     VALUES($1,$2,$3,$4,$5,coalesce($6::timestamptz,now()))
     ON CONFLICT(owner_id,user_id) DO UPDATE SET name=$3,is_member=$4,level=$5,last_login=coalesce($6,demo_customers.last_login)`,
      [user.profile.id, userId, name, isMember, level, lastLogin],
    )
    return { userId }
  }
  @Post('demo/orders')
  async order(@Actor() user: Session, @Body() body: unknown) {
    const parsed = demoOrder.safeParse(body)
    if (!parsed.success) throw new BadRequestException()
    const db = await this.services.connect()
    try {
      await db.transaction((tx) => recordOrder(tx, user.profile.id, parsed.data, new Date()))
      return parsed.data
    } catch (e) {
      if (e instanceof RuntimeInputError) throw new BadRequestException(e.message)
      throw e
    }
  }
  @Put('demo/inventory')
  async inventory(@Actor() user: Session, @Body() body: unknown) {
    const parsed = inventoryInput.safeParse(body)
    if (!parsed.success) throw new BadRequestException()
    const { workflowId, template, remaining } = parsed.data
    const db = await this.services.connect()
    const rows = await db.query(
      `INSERT INTO demo_inventory(workflow_id,template,remaining)
    SELECT id,$3,$4 FROM active_workflows WHERE owner_id=$1 AND id=$2 FOR SHARE
    ON CONFLICT(workflow_id,template) DO UPDATE SET remaining=$4 RETURNING remaining`,
      [user.profile.id, workflowId, template, remaining],
    )
    if (!rows.length) throw new NotFoundException()
    return rows[0]
  }
}
