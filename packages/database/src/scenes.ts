import type { DataSource } from 'typeorm'
export const sceneActive = "touched > clock_timestamp() - interval '24 hours'"
export async function expireScenes(db: DataSource) {
  await db.query(`DELETE FROM scenario_sessions WHERE id IN (
 SELECT id FROM scenario_sessions WHERE NOT (${sceneActive}) ORDER BY touched LIMIT 100 FOR UPDATE SKIP LOCKED
)`)
}
