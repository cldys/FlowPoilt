import { readConfig } from '@flowpilot/config'
import { createDatabase, seedDemo } from './index'

async function main() {
  const cfg = readConfig()
  const db = await createDatabase(cfg).initialize()
  try {
    switch (process.argv[2]) {
      case 'migrate':
        console.log('已应用迁移数', (await db.runMigrations()).length)
        break
      case 'seed':
        await seedDemo(db, cfg)
        console.log('本地演示账号已初始化。已有账号未改动。')
        break
      case 'revert':
        if (
          cfg.NODE_ENV === 'production' ||
          !['127.0.0.1', 'localhost'].includes(cfg.DB_HOST) ||
          process.env.CONFIRM_REVERT !== cfg.DB_NAME
        )
          throw new Error('仅支持已备份的本地开发库，请设置 CONFIRM_REVERT 为数据库名')
        await db.undoLastMigration()
        break
      default:
        throw new Error('未知数据库命令')
    }
  } finally {
    await db.destroy()
  }
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : '数据库操作失败')
  process.exitCode = 1
})
