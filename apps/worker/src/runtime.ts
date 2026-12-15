import { Queue, Worker } from 'bullmq'
import { redisOptions, type Config } from '@flowpilot/config'
import {
  advanceExecution,
  modelGateway,
  claimDeliveries,
  type createDatabase,
  type Delivery,
} from '@flowpilot/database'

export function runtimeQueue(
  db: ReturnType<typeof createDatabase>,
  config: Config,
  onError: (error: Error) => void,
) {
  const name = 'flowpilot-exec-' + config.DB_NAME
  const connection = redisOptions(config)
  const gateway = modelGateway()
  const queue = new Queue<Delivery>(name, {
    connection: { ...connection, enableOfflineQueue: false, maxRetriesPerRequest: 1 },
  })
  const consumer = new Worker<Delivery>(
    name,
    async (job) => {
      await advanceExecution(db, job.data.id, job.data.version, gateway)
    },
    { connection, concurrency: 4 },
  )
  queue.on('error', onError)
  consumer.on('error', onError)
  consumer.on('failed', (_, error) => onError(error))
  let closed = false
  let active: Promise<void> | undefined
  async function deliver() {
    const batch = await claimDeliveries(db)
    if (batch.length)
      await queue.addBulk(
        batch.map((data) => ({
          name: 'step',
          data,
          opts: {
            jobId: data.id + '-' + data.version,
            removeOnComplete: true,
            removeOnFail: true,
          },
        })),
      )
  }
  function poll() {
    if (!closed && !active)
      active = deliver()
        .catch(onError)
        .finally(() => {
          active = undefined
        })
  }
  const timer = setInterval(poll, 150)
  consumer.on('completed', poll)
  return {
    async ready() {
      await Promise.all([queue.waitUntilReady(), consumer.waitUntilReady()])
      poll()
    },
    async close() {
      closed = true
      clearInterval(timer)
      await active
      await consumer.close()
      await queue.close()
    },
  }
}
