import 'reflect-metadata'
import { Injectable, Module, Logger, OnModuleInit, OnApplicationShutdown } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import Redis from 'ioredis'
import { Worker } from 'bullmq'
import { heartbeatKey, readConfig, redisOptions } from '@flowpilot/config'
import {
  createDatabase,
  indexNextDocument,
  retrievalProvider,
  expireScenes,
} from '@flowpilot/database'
import { runtimeQueue } from './runtime'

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
  private runtime?: ReturnType<typeof runtimeQueue>
  private lastError = 0
  private cleanupAt = 0
  private readonly retrieval = retrievalProvider()
  private indexing?: Promise<void>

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
      const [schema] = await this.db.query(
        "SELECT to_regclass('public.execution_outbox') AS outbox,to_regclass('public.knowledge_docs') AS knowledge,to_regclass('public.scenario_sessions') AS scenes",
      )
      if (schema.scenes && Date.now() >= this.cleanupAt && !this.stopped) {
        this.cleanupAt = Date.now() + 60000
        await expireScenes(this.db)
      }
      // Remote embedding batches must not starve the independent readiness heartbeat.
      if (schema.knowledge && !this.stopped && !this.indexing) {
        this.indexing = indexNextDocument(this.db, this.retrieval)
          .then(() => {})
          .catch(() => {
            this.logger.error('知识索引任务失败')
            this.lastError = Date.now()
          })
          .finally(() => {
            this.indexing = undefined
          })
      }
      if (!this.runtime && schema.outbox && !this.stopped) {
        this.runtime = runtimeQueue(this.db, this.config, (error) => {
          if (Date.now() - this.lastError > 10000)
            this.logger.error('执行队列异常 · ' + error.name)
          this.lastError = Date.now()
          this.setOnline(false)
        })
        await this.runtime.ready()
      }
      if (
        this.runtime &&
        this.worker.isRunning() &&
        !this.stopped &&
        Date.now() - this.lastError > 3000
      ) {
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
    await this.runtime?.close()
    await this.indexing
    await this.worker.close()
    this.redis.disconnect()
    if (this.db.isInitialized) await this.db.destroy()
  }
}
@Module({ providers: [ReadinessWorker] })
class WorkerModule {}
void NestFactory.createApplicationContext(WorkerModule).then((app) => app.enableShutdownHooks())
