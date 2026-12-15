import type { Config } from '@flowpilot/config'
import type { DataSource } from 'typeorm'
import { hashPassword } from './password'

const accounts = [
  ['operator-a', '运营甲', 'operator'],
  ['operator-d', '运营丁', 'operator'],
  ['approver-b', '审批乙', 'approver'],
  ['approver-c', '审批丙', 'approver'],
  ['admin', '系统管理员', 'admin'],
] as const

export async function seedDemo(db: DataSource, cfg: Config) {
  const password = cfg.DEMO_PASSWORD
  const local =
    ['127.0.0.1', 'localhost'].includes(cfg.DB_HOST) &&
    /^flowpilot(?:_test_[0-9a-f]+)?$/.test(cfg.DB_NAME)
  const demo =
    process.env.FLOWPILOT_PORTFOLIO === '1' &&
    cfg.DB_HOST === '/var/run/postgresql' &&
    cfg.DB_NAME === 'flowpilot_portfolio'
  if (
    !password ||
    cfg.NODE_ENV === 'production' ||
    (!local && !demo) ||
    db.options.database !== cfg.DB_NAME
  ) {
    throw new Error('演示账号只允许在本地 FlowPilot 开发或临时测试库中创建，请检查配置。')
  }
  await db.transaction(async (tx) => {
    const [schema] = await tx.query("SELECT to_regclass('public.demo_profiles') AS profiles")
    for (const [account, name, role] of accounts) {
      const email = account + '@flowpilot.test'
      const users = await tx.query(
        'INSERT INTO users(email,display_name,password_hash) VALUES($1,$2,$3) ON CONFLICT(email) DO NOTHING RETURNING id',
        [email, name, await hashPassword(password)],
      )
      // Re-seeding must never reactivate an account or restore revoked roles.
      if (users.length)
        await tx.query('INSERT INTO user_roles(user_id,role_code) VALUES($1,$2)', [
          users[0].id,
          role,
        ])
      if (users.length && schema.profiles)
        await tx.query(
          'INSERT INTO demo_customers(owner_id,user_id,name,is_member,level) SELECT $1,code,name,member,level FROM demo_profiles',
          [users[0].id],
        )
    }
  })
}
