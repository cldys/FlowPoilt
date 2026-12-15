import { test } from 'node:test'
import assert from 'node:assert/strict'
import config from '../packages/config/dist/index.js'
import contracts from '../packages/contracts/dist/index.js'
const values = {
  DB_HOST: 'localhost',
  DB_PORT: '15437',
  DB_NAME: 'flowpilot_test',
  DB_USER: 'test',
  DB_PASSWORD: 'sample',
  JWT_SECRET: 'x'.repeat(32),
  REDIS_HOST: 'localhost',
  REDIS_PORT: '16387',
}
test('配置校验端口并隔离不同数据库的心跳', () => {
  const options = config.readConfig(values)
  assert.equal(options.DB_PORT, 15437)
  assert.notEqual(
    config.heartbeatKey(options),
    config.heartbeatKey({ ...options, DB_NAME: 'flowpilot' }),
  )
  assert.throws(() => config.readConfig({ ...values, REDIS_PORT: '99999' }), /REDIS_PORT/)
})
test('配置错误不回显密钥值', () => {
  assert.throws(
    () => config.readConfig({ ...values, JWT_SECRET: 'private-value' }),
    (error) => error.message.includes('JWT_SECRET') && !error.message.includes('private-value'),
  )
})
test('健康响应缺少依赖信息时拒绝解析', () => {
  assert.equal(contracts.healthSchema.safeParse({ ready: true }).success, false)
})
