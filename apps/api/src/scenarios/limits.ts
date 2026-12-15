import { HttpException, ServiceUnavailableException } from '@nestjs/common'
import { createHash } from 'node:crypto'
import type { Request } from 'express'
import type { EntityManager } from 'typeorm'
import type { Services } from '../services'

export async function countCreation(services: Services, req: Request) {
  // Only the isolated container listens behind our proxy, which overwrites this header.
  const proxied =
    process.env.FLOWPILOT_PORTFOLIO === '1' && services.config.DB_HOST === '/var/run/postgresql'
  const address = (proxied && req.header('X-Real-IP')) || req.socket.remoteAddress || 'local'
  const key =
    'flowpilot:guest:' +
    services.config.DB_NAME +
    ':' +
    createHash('sha256').update(address).digest('hex')
  const created = await services.cache
    .eval(
      "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end; return n",
      1,
      key,
    )
    .catch(() => {
      throw new ServiceUnavailableException('体验暂不可用')
    })
  if (Number(created) > 12) throw new HttpException('请稍后再创建体验副本', 429)
}

// Database-scoped slots release automatically on commit, rollback or disconnection.
export async function reserveRun(tx: EntityManager) {
  for (let slot = 0; slot < 4; slot++) {
    const [lock] = await tx.query(
      "SELECT pg_try_advisory_xact_lock(hashtext('flowpilot:scene-run'),$1::int) AS acquired",
      [slot],
    )
    if (lock.acquired) return
  }
  throw new HttpException('并行体验已满，请重试', 429)
}
