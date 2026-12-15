import type { DataSource } from 'typeorm'
export async function controlExecution(
  db: DataSource,
  owner: string,
  id: string,
  action: 'resume' | 'cancel',
) {
  return db.transaction(async (tx) => {
    const [run] = await tx.query(
      'SELECT status,node_id,version FROM executions WHERE id=$1 AND owner_id=$2 FOR UPDATE',
      [id, owner],
    )
    if (!run) return null
    const resume = action === 'resume'
    if (
      resume ? run.status !== 'FAILED' : !['READY', 'WAITING', 'RETRYING'].includes(run.status)
    )
      return false
    const status = resume ? 'READY' : 'CANCELLED'
    const seq = run.version + 1
    await tx.query(
      `UPDATE executions SET status=$2,version=$3,updated_at=now(),attempt=0,
      available_at=CASE WHEN $2='READY' THEN now() END,reason=$4 WHERE id=$1`,
      [id, status, seq, resume ? null : '用户取消'],
    )
    await tx.query(
      'INSERT INTO execution_events(execution_id,seq,kind,payload) VALUES($1,$2,$3,$4)',
      [id, seq, resume ? 'RESUMED' : 'CANCELLED', { nodeId: run.node_id }],
    )
    await tx.query(
      "INSERT INTO audit_events(actor_id,action,resource_type,resource_id) VALUES($1,$2,'execution',$3)",
      [owner, resume ? 'execution.resumed' : 'execution.cancelled', id],
    )
    return { id, status, version: seq }
  })
}
