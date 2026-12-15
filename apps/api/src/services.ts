import { Injectable, OnApplicationShutdown } from '@nestjs/common'
import Redis from 'ioredis'
import { readConfig, heartbeatKey, redisOptions } from '@flowpilot/config'
import { modelGateway, retrievalProvider, createDatabase } from '@flowpilot/database'
import type { Health } from '@flowpilot/contracts'

@Injectable()
export class Services implements OnApplicationShutdown {
  readonly gateway = modelGateway()
  readonly retrieval = retrievalProvider()
  readonly config = readConfig()
  readonly db = createDatabase(this.config)
  readonly cache = new Redis({
    ...redisOptions(this.config),
    enableOfflineQueue: false,
    commandTimeout: 1500,
    maxRetriesPerRequest: 1,
  })
  private opening?: Promise<void>

  constructor() {
    this.cache.on('error', () => {}) // readiness exposes outages without logging Redis credentials
  }

  async connect() {
    if (!this.db.isInitialized) {
      this.opening ??= this.db
        .initialize()
        .then(() => {})
        .finally(() => {
          this.opening = undefined
        })
      await this.opening
    }
    return this.db
  }

  async health(): Promise<Health> {
    const [postgres, redis, worker] = await Promise.all([
      this.connect()
        .then((db) => db.query('SELECT 1'))
        .then(
          () => true,
          () => false,
        ),
      this.cache.ping().then(
        (v) => v === 'PONG',
        () => false,
      ),
      this.cache.exists(heartbeatKey(this.config)).then(
        (v) => v === 1,
        () => false,
      ),
    ])
    return { ready: postgres && redis && worker, checks: { postgres, redis, worker } }
  }

  async onApplicationShutdown() {
    this.cache.disconnect()
    if (this.db.isInitialized) await this.db.destroy()
  }
}
