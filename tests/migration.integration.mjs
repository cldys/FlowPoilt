import test from 'node:test'
import assert from 'node:assert/strict'
import { isolatedDb } from './isolated-db.mjs'
import database from '../packages/database/dist/index.js'

test('旧演示环境变量不能再授权专用套接字库创建测试账号', async (t) => {
  const previous = process.env
  process.env = { ...previous, FLOWPILOT_PORTFOLIO: '1' }
  t.after(() => {
    process.env = previous
  })
  const cfg = {
    NODE_ENV: 'development',
    DB_HOST: '/var/run/postgresql',
    DB_NAME: 'flowpilot_portfolio',
    DEMO_PASSWORD: 'test-only-password',
  }
  // 拒绝必须发生在尝试任何数据库操作之前。
  await assert.rejects(database.seedDemo(database.createDatabase(cfg), cfg), /只允许在本地/)
})

test('独立测试库可升级、撤回并重新初始化，种子不会覆盖已撤销的权限', async (t) => {
  const { db, cfg } = await isolatedDb(t)
  const applied = await db.runMigrations()
  assert(applied.length > 0)
  assert.equal((await db.runMigrations()).length, 0)
  await assert.rejects(database.seedDemo(db, { ...cfg, NODE_ENV: 'production' }))
  await database.seedDemo(db, cfg)
  const users = await db.query('SELECT * FROM users ORDER BY email')
  assert.equal(users.length, 5)
  assert.equal(new Set(users.map((u) => u.password_hash)).size, 5)
  assert(await database.matchesPassword(cfg.DEMO_PASSWORD, users[0].password_hash))
  const roles = await db.query('SELECT * FROM user_roles')
  assert.equal(roles.length, 5)
  await db.query('DELETE FROM user_roles WHERE user_id=$1', [roles[0].user_id])
  await database.seedDemo(db, cfg)
  assert.equal((await db.query('SELECT id FROM users')).length, 5)
  assert.equal((await db.query('SELECT * FROM user_roles')).length, 4)
  for (const _ of applied) await db.undoLastMigration()
  assert.equal((await db.query("SELECT to_regclass('public.users') AS tbl"))[0].tbl, null)
  assert.equal((await db.runMigrations()).length, applied.length)
})
