import 'reflect-metadata'
import { Injectable, Module, Logger, OnModuleInit, OnApplicationShutdown } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import Redis from 'ioredis'
import { Worker } from 'bullmq'
import { heartbeatKey, readConfig, redisOptions } from '@flowpilot/config'
import { createDatabase } from '@flowpilot/database'

@Injectable()
class ReadinessWorker implements OnModuleInit, OnApplicationShutdown {
  private readonly config = readConfig()
  private readonly db = createDatabase(this.config)
  private readonly logger = new Logger(ReadinessWorker.name)
  private readonly redis = new Redis({
    ...redisOptions(this.config),
    enableOfflineQueue: false,
    commandTimeout: 1500,
    maxRetriesPerRequest: 1,
  })
  private readonly worker = new Worker(
    'flowpilot-health-' + this.config.DB_NAME,
    async () => {
      await this.db.query('SELECT 1')
      return { ready: true }
    },
    { connection: redisOptions(this.config) },
  )
  private timer?: NodeJS.Timeout
  private online = false
  private stopped = false

  async onModuleInit() {
    this.redis.on('error', () => {})
    this.worker.on('error', () => this.setOnline(false))
    await this.worker.waitUntilReady()
    await this.pulse()
  }
  private setOnline(value: boolean) {
    if (value !== this.online) this.logger.log(value ? 'Worker ready' : 'Worker unavailable')
    this.online = value
  }
  private async pulse() {
    try {
      if (!this.db.isInitialized) await this.db.initialize()
      await this.db.query('SELECT 1')
      if (this.worker.isRunning() && !this.stopped) {
        await this.redis.set(heartbeatKey(this.config), '1', 'EX', 10)
        this.setOnline(true)
      }
    } catch {
      this.setOnline(false)
    }
    if (!this.stopped) this.timer = setTimeout(() => void this.pulse(), 3000)
  }
  async onApplicationShutdown() {
    this.stopped = true
    clearTimeout(this.timer)
    await this.worker.close()
    this.redis.disconnect()
    if (this.db.isInitialized) await this.db.destroy()
  }
}
@Module({ providers: [ReadinessWorker] })
class WorkerModule {}
void NestFactory.createApplicationContext(WorkerModule).then((app) => app.enableShutdownHooks())
