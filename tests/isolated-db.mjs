import { randomBytes } from 'node:crypto'
import configuration from '../packages/config/dist/index.js'
import database from '../packages/database/dist/index.js'

export async function isolatedDb(t) {
  const root = configuration.readConfig()
  if (
    root.NODE_ENV === 'production' ||
    root.DB_HOST !== '127.0.0.1' ||
    root.DB_NAME !== 'flowpilot' ||
    (root.DB_PORT !== 15437 &&
      !(
        root.NODE_ENV === 'test' &&
        root.DB_PORT === Number(process.env.FLOWPILOT_LAB_PORT) &&
        root.DB_USER === 'postgres'
      ))
  )
    throw Error('只允许在本地 FlowPilot 容器中建立测试库')
  const name = 'flowpilot_test_' + randomBytes(8).toString('hex')
  const cfg = {
    ...root,
    NODE_ENV: 'test',
    DB_NAME: name,
    DEMO_PASSWORD: randomBytes(16).toString('hex'),
    JWT_SECRET: randomBytes(32).toString('hex'),
  }
  const admin = await database.createDatabase(root).initialize()
  const db = database.createDatabase(cfg)
  try {
    await admin.query('CREATE DATABASE ' + name)
  } catch (e) {
    await admin.destroy()
    throw e
  }
  t.after(async () => {
    try {
      if (db.isInitialized) await db.destroy()
      await admin.query('DROP DATABASE ' + name)
    } finally {
      await admin.destroy()
    }
  })
  await db.initialize()
  return { db, cfg }
}
