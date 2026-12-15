import {
  Body,
  BadRequestException,
  CanActivate,
  ConflictException,
  Req,
  NotFoundException,
  Controller,
  createParamDecorator,
  ExecutionContext,
  Get,
  Injectable,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import { randomUUID } from 'node:crypto'
import type { Request, Response } from 'express'
import { correct } from './correction'
import {
  beginScene,
  runScene,
  scenarioCode,
  rewardEdit,
  resetScene,
  resetMine,
  copyScene,
} from '@flowpilot/contracts'
import { sceneActive } from '@flowpilot/database'
import { saveDraft } from './copy'
import { SessionGuard, Actor, Needs, type Session } from '../auth'
import { Services } from '../services'
import { catalogue, seedFor } from './catalog'
import { identity, locked, own, view, mutate, readRun, restore } from './store'
import { execute } from './run'
import { countCreation, reserveRun } from './limits'
const policy = { issuer: 'flowpilot-api', audience: 'scenario-guest' } as const
const Owner = createParamDecorator(
  (_, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().sceneOwner,
)
@Injectable()
export class ScenarioGuard implements CanActivate {
  constructor(
    private services: Services,
    private jwt: JwtService,
    private sessions: SessionGuard,
  ) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx
      .switchToHttp()
      .getRequest<Request & { sceneOwner: string; guestOwner?: string }>()
    const user = await this.sessions.optional(req)
    const cookie = req.headers.cookie
      ?.split(';')
      .map((s) => s.trim())
      .find((s) => s.startsWith('fp_guest='))
      ?.slice(9)
    const secret = this.services.config.JWT_SECRET
    const claims = cookie
      ? await this.jwt
          .verifyAsync<{ sub: string }>(cookie, { ...policy, secret, algorithms: ['HS256'] })
          .catch(() => null)
      : null
    if (claims) req.guestOwner = 'guest/' + claims.sub
    if (user) {
      req.sceneOwner = 'user/' + user.profile.id
      return true
    }
    const sub = claims?.sub || randomUUID()
    if (!claims) {
      const token = await this.jwt.signAsync(
        { sub },
        { ...policy, secret, algorithm: 'HS256', expiresIn: '7d' },
      )
      ctx
        .switchToHttp()
        .getResponse<Response>()
        .cookie('fp_guest', token, {
          path: '/api',
          httpOnly: true,
          sameSite: 'strict',
          secure: this.services.config.NODE_ENV === 'production',
          maxAge: 604800000,
        })
    }
    req.sceneOwner = 'guest/' + sub
    return true
  }
}
@Controller()
@UseGuards(ScenarioGuard)
export class ScenariosController {
  constructor(private services: Services) {}
  @Get('scenarios')
  list() {
    return catalogue
  }
  @Get('scenario-sessions')
  async mine(@Owner() owner: string) {
    const db = await this.services.connect()
    return db.query(
      `SELECT ${identity} FROM scenario_sessions WHERE owner=$1 AND ${sceneActive} ORDER BY code`,
      [owner],
    )
  }
  @Post('scenarios/:code/sessions')
  async start(
    @Req() req: Request,
    @Owner() owner: string,
    @Param('code') name: string,
    @Body() input: unknown,
  ) {
    const code = scenarioCode.safeParse(name),
      body = beginScene.safeParse(input)
    if (!code.success || !body.success) throw new BadRequestException()
    const seed = seedFor(code.data)
    if (seed.card.version !== body.data.version) throw new ConflictException()
    return locked(await this.services.connect(), owner, async (tx) => {
      await tx.query(
        `DELETE FROM scenario_sessions WHERE owner=$1 AND code=$2 AND NOT (${sceneActive})`,
        [owner, code.data],
      )
      const inserted = await tx.query(
        'INSERT INTO scenario_sessions(owner,code,seed,draft) VALUES ($1,$2,$3,$4) ON CONFLICT(owner,code) DO NOTHING RETURNING id',
        [owner, code.data, seed, seed.original],
      )
      if (inserted.length && owner.startsWith('guest/')) await countCreation(this.services, req)
      const [row] = await tx.query(
        'SELECT id FROM scenario_sessions WHERE owner=$1 AND code=$2',
        [owner, code.data],
      )
      return view(tx, await own(tx, owner, row.id))
    })
  }
  @Get('scenario-sessions/:id')
  async read(@Owner() owner: string, @Param('id', ParseUUIDPipe) id: string) {
    return locked(await this.services.connect(), owner, async (tx) =>
      view(tx, await own(tx, owner, id)),
    )
  }
  @Post('scenario-sessions/reset-mine')
  async resetAll(@Owner() owner: string, @Body() input: unknown) {
    const parsed = resetMine.safeParse(input)
    if (!parsed.success) throw new BadRequestException()
    const { key, sessions } = parsed.data
    return locked(await this.services.connect(), owner, async (tx) => {
      const signature = 'batch' + JSON.stringify(sessions)
      const [previous] = await tx.query(
        `SELECT signature FROM scenario_receipts r JOIN scenario_sessions s ON s.id=r.scene_id WHERE s.owner=$1 AND r.key=$2 AND r.scene_id=$3`,
        [owner, key, sessions[0]!.id],
      )
      if (previous?.signature === signature) return { reset: sessions.length }
      const rows = await tx.query(
        `SELECT ${identity} FROM scenario_sessions WHERE owner=$1 AND ${sceneActive} ORDER BY code FOR UPDATE`,
        [owner],
      )
      if (
        previous ||
        rows.length !== sessions.length ||
        sessions.some((item, i) =>
          Object.entries(item).some(([key, value]) => rows[i][key] !== value),
        )
      )
        throw new ConflictException()
      for (const { id } of sessions) await restore(tx, await own(tx, owner, id))
      await tx.query('INSERT INTO scenario_receipts(scene_id,key,signature) VALUES($1,$2,$3)', [
        sessions[0]!.id,
        key,
        signature,
      ])
      return { reset: sessions.length }
    })
  }
  @Post('scenario-sessions/:id/copy-draft')
  @UseGuards(SessionGuard)
  @Needs('workflow:manage-own')
  async copy(
    @Actor() actor: Session,
    @Req() req: Request & { guestOwner?: string },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: unknown,
  ) {
    const parsed = copyScene.safeParse(input)
    if (!parsed.success) throw new BadRequestException()
    const owner = parsed.data.guest ? req.guestOwner : 'user/' + actor.profile.id
    if (!owner) throw new NotFoundException()
    return locked(await this.services.connect(), owner, async (tx) =>
      saveDraft(tx, await own(tx, owner, id), actor.profile.id, parsed.data),
    )
  }
  @Post('scenario-sessions/:id/reset')
  async reset(
    @Owner() owner: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: unknown,
  ) {
    const parsed = resetScene.safeParse(input)
    if (!parsed.success) throw new BadRequestException()
    return mutate(await this.services.connect(), owner, id, parsed.data, 'reset', restore)
  }
  @Post('scenario-sessions/:id/reward')
  async edit(
    @Owner() owner: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: unknown,
  ) {
    const parsed = rewardEdit.safeParse(input)
    if (!parsed.success) throw new BadRequestException()
    return mutate(
      await this.services.connect(),
      owner,
      id,
      parsed.data,
      'edit',
      async (tx, s) =>
        correct(tx, s, s.runId ? await readRun(tx, s, s.runId) : null, parsed.data.decision),
    )
  }
  @Get('scenario-sessions/:id/runs/:runId')
  async replay(
    @Owner() owner: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('runId', ParseUUIDPipe) runId: string,
  ) {
    return locked(await this.services.connect(), owner, async (tx) =>
      readRun(tx, await own(tx, owner, id, false), runId),
    )
  }
  @Post('scenario-sessions/:id/runs')
  async run(
    @Owner() owner: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: unknown,
  ) {
    const data = runScene.safeParse(input)
    if (!data.success) throw new BadRequestException()
    return mutate(await this.services.connect(), owner, id, data.data, 'run', async (tx, s) => {
      await reserveRun(tx)
      await execute(tx, s, data.data.command)
    })
  }
}
