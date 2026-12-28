import { ServiceUnavailableException } from '@nestjs/common'
import type { EntityManager } from 'typeorm'

// Check the actual database, including partially upgraded development installations.
export async function requireRehearsalStorage(db: EntityManager) {
  const [status] = await db.query(`
   SELECT count(*)=3 AND to_regclass('rehearsal_reviews') IS NOT NULL AS ready FROM pg_attribute
   WHERE NOT attisdropped AND (
    (attrelid=to_regclass('rehearsal_sets') AND attname IN ('source_definition','generation'))
    OR (attrelid=to_regclass('rehearsal_runs') AND attname='summary'))
 `)
  if (!status?.ready)
    throw new ServiceUnavailableException('服务尚未完成预演升级，请联系管理员')
}
