import type { DataSource } from 'typeorm'
export type Delivery = { id: string; version: number }

// A successful enqueue alone never acknowledges a job. Only advancing the execution
// closes this outbox row. An expired lease covers a crash before or after Redis accepted it.
export async function claimDeliveries(db: DataSource): Promise<Delivery[]> {
  return db.query(`WITH due AS (
   SELECT execution_id,version FROM execution_outbox
   WHERE done_at IS NULL AND available_at<=now() AND (lease_until IS NULL OR lease_until<=now())
   ORDER BY available_at,execution_id LIMIT 50 FOR UPDATE SKIP LOCKED
 ), reserved AS (
   UPDATE execution_outbox o SET lease_until=now()+interval '5 seconds',attempts=attempts+1
   FROM due WHERE o.execution_id=due.execution_id AND o.version=due.version
   RETURNING o.execution_id AS id,o.version
 ) SELECT * FROM reserved`)
}
