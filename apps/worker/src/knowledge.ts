import {
  indexConcurrency,
  indexNextDocument,
  type createDatabase,
  type Retrieval,
} from '@flowpilot/database'

export function knowledgeWorker(
  db: ReturnType<typeof createDatabase>,
  provider: Retrieval | undefined,
  onError: (error: Error) => void,
) {
  const limit = indexConcurrency()
  // Leave connections in this worker's eight-connection pool for runtime jobs and readiness.
  const localLimit = Math.min(6, limit)
  const active = new Set<Promise<void>>()
  let closed = false
  async function drain() {
    while (!closed) {
      if (!(await indexNextDocument(db, provider, limit))) break
    }
  }
  return {
    poll() {
      while (!closed && active.size < localLimit) {
        const slot = drain()
          .catch(onError)
          .finally(() => active.delete(slot))
        active.add(slot)
      }
    },
    async close() {
      closed = true
      await Promise.all(active)
    },
  }
}
