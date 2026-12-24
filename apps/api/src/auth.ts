import {
  Body,
  CanActivate,
  Controller,
  createParamDecorator,
  ExecutionContext,
  Get,
  HttpCode,
  HttpException,
  Injectable,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
  BadRequestException,
  ServiceUnavailableException,
  ForbiddenException,
  SetMetadata,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { JwtService } from '@nestjs/jwt'
import type { Request, Response } from 'express'
import { matchesPassword } from '@flowpilot/database'
import { loginSchema, profileSchema, type Profile } from '@flowpilot/contracts'
import { Services } from './services'

const idleSeconds = 2 * 60 * 60
const cookieName = 'fp_session'
const jwtPolicy = { issuer: 'flowpilot-api', audience: 'flowpilot-web' } as const
export type Session = { profile: Profile; sessionId: string }
type AuthorizedRequest = Request & { auth: Session }
export const Actor = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) =>
    ctx.switchToHttp().getRequest<AuthorizedRequest>().auth,
)
const required = Symbol('permission')
export const Needs = (permission: string) => SetMetadata(required, permission)

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly services: Services,
    private readonly jwt: JwtService,
    private readonly reflector: Reflector,
  ) {}
  protected async resolveSession(req: Request): Promise<Session> {
    const token = req.headers.cookie
      ?.split(';')
      .map((item) => item.trim())
      .find((item) => item.startsWith(cookieName + '='))
      ?.slice(cookieName.length + 1)
    if (!token) throw new UnauthorizedException()
    let sessionId: string
    try {
      const payload = await this.jwt.verifyAsync<{ sid: string }>(token, {
        ...jwtPolicy,
        secret: this.services.config.JWT_SECRET,
        algorithms: ['HS256'],
      })
      sessionId = payload.sid
    } catch {
      throw new UnauthorizedException()
    }
    const db = await this.services.connect()
    const [profile] = await db.query(
      `
     SELECT u.id,u.email,u.display_name AS "displayName",
       ARRAY(SELECT r.name FROM user_roles ur JOIN roles r ON ur.role_code=r.code WHERE ur.user_id=u.id ORDER BY r.code) AS roles,
       ARRAY(SELECT DISTINCT rp.permission_code FROM user_roles ur JOIN role_permissions rp ON rp.role_code=ur.role_code WHERE ur.user_id=u.id ORDER BY rp.permission_code) AS permissions
     FROM auth_sessions s JOIN users u ON u.id=s.user_id
     WHERE s.id=$1 AND u.active AND s.revoked_at IS NULL AND s.expires_at>now()`,
      [sessionId],
    )
    if (!profile) throw new UnauthorizedException()
    return { profile: profileSchema.parse(profile), sessionId }
  }
  async optional(req: Request) {
    try {
      return await this.resolveSession(req)
    } catch (e) {
      if (!(e instanceof UnauthorizedException)) throw e
    }
  }
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<AuthorizedRequest>()
    req.auth = await this.resolveSession(req)
    const permission = this.reflector.getAllAndOverride<string>(required, [
      ctx.getHandler(),
      ctx.getClass(),
    ])
    if (permission && !req.auth.profile.permissions.includes(permission))
      throw new ForbiddenException()
    return true
  }
}

@Controller()
export class AuthController {
  constructor(
    private readonly services: Services,
    private readonly jwt: JwtService,
  ) {}
  private get cookieOptions() {
    return {
      path: '/api',
      httpOnly: true,
      sameSite: 'strict' as const,
      secure: this.services.config.NODE_ENV === 'production',
    }
  }
  private signSession(sessionId: string) {
    return this.jwt.signAsync(
      { sid: sessionId },
      {
        ...jwtPolicy,
        algorithm: 'HS256',
        secret: this.services.config.JWT_SECRET,
        expiresIn: idleSeconds,
      },
    )
  }
  private setSessionCookie(res: Response, token: string) {
    res.cookie(cookieName, token, { ...this.cookieOptions, maxAge: idleSeconds * 1000 })
  }
  @Post('auth/login')
  @HttpCode(200)
  async login(
    @Body() input: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = loginSchema.safeParse(input)
    if (!result.success) throw new BadRequestException('请输入邮箱和密码')
    const { email, password } = result.data
    const key = [
      'flowpilot',
      'login',
      this.services.config.DB_NAME,
      req.socket.remoteAddress,
      Math.floor(Date.now() / 60000),
    ].join(':')
    const count = await this.services.cache
      .multi()
      .incr(key)
      .expire(key, 90)
      .exec()
      .catch(() => null)
    if (!count || count[0]?.[0]) throw new ServiceUnavailableException()
    if (Number(count[0]?.[1]) > 25) throw new HttpException('请稍后再试', 429)
    const db = await this.services.connect()
    const [user] = await db.query(
      'SELECT id,password_hash FROM users WHERE email=$1 AND active',
      [email],
    )
    const valid = await matchesPassword(password, user?.password_hash ?? '')
    if (!valid || !user) throw new UnauthorizedException('账号或密码错误')
    const token = await db.transaction(async (tx) => {
      const [session] = await tx.query(
        `INSERT INTO auth_sessions(user_id,expires_at)
         SELECT id,now()+ $2 * interval '1 second' FROM users WHERE id=$1 AND active RETURNING id`,
        [user.id, idleSeconds],
      )
      if (!session) throw new UnauthorizedException()
      await tx.query(
        "INSERT INTO audit_events(actor_id,action,resource_type) VALUES($1,'auth.login','session')",
        [user.id],
      )
      return this.signSession(session.id)
    })
    this.setSessionCookie(res, token)
    return { authenticated: true }
  }

  @Post('auth/activity')
  @UseGuards(SessionGuard)
  @HttpCode(204)
  async activity(@Actor() session: Session, @Res({ passthrough: true }) res: Response) {
    const db = await this.services.connect()
    const token = await this.signSession(session.sessionId)
    // A concurrent logout or expiry between the guard and this write must win.
    const [, affected] = await db.query(
      `UPDATE auth_sessions s
       SET expires_at=GREATEST(s.expires_at, now() + $2 * interval '1 second')
       WHERE s.id=$1 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
         AND EXISTS (SELECT 1 FROM users u WHERE u.id=s.user_id AND u.active)`,
      [session.sessionId, idleSeconds],
    )
    if (!affected) throw new UnauthorizedException()
    this.setSessionCookie(res, token)
  }

  @Get('me')
  @UseGuards(SessionGuard)
  me(@Actor() session: Session) {
    return session.profile
  }

  @Post('auth/logout')
  @UseGuards(SessionGuard)
  @HttpCode(204)
  async logout(@Actor() session: Session, @Res({ passthrough: true }) res: Response) {
    const db = await this.services.connect()
    await db.transaction(async (tx) => {
      const [, affected] = await tx.query(
        'UPDATE auth_sessions SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL',
        [session.sessionId],
      )
      if (affected)
        await tx.query(
          "INSERT INTO audit_events(actor_id,action,resource_type) VALUES($1,'auth.logout','session')",
          [session.profile.id],
        )
    })
    res.clearCookie(cookieName, this.cookieOptions)
  }
}
