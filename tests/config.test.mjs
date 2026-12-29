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
test('API 默认仅监听本机，容器可显式启用跨容器访问', () => {
  assert.equal(config.readConfig(values).API_HOST, '127.0.0.1')
  assert.equal(config.readConfig({ ...values, API_HOST: '0.0.0.0' }).API_HOST, '0.0.0.0')
  assert.throws(() => config.readConfig({ ...values, API_HOST: 'invalid' }), /API_HOST/)
})
test('健康响应缺少依赖信息时拒绝解析', () => {
  assert.equal(contracts.healthSchema.safeParse({ ready: true }).success, false)
})

test('开发启动按密钥分别启用 DeepSeek 和百炼，尊重显式配置', async (t) => {
  const { modelGateway, retrievalProvider } = await import('../packages/database/dist/index.js')
  const prior = process.env
  t.after(() => {
    process.env = prior
  })
  process.env = {}
  process.env.DEEPSEEK_API_KEY = 'synthetic'
  process.env.DASHSCOPE_API_KEY = 'synthetic-vector'
  assert.equal(modelGateway(), undefined)
  assert.equal(retrievalProvider(), undefined)
  process.env.npm_lifecycle_event = 'dev'
  assert.deepEqual(modelGateway(), { provider: 'deepseek', model: 'deepseek-flash' })
  assert.equal(typeof retrievalProvider()?.embed, 'function')
  process.env.FLOWPILOT_RETRIEVAL_PROVIDER = 'off'
  assert.equal(retrievalProvider(), undefined)
  assert.equal(modelGateway()?.provider, 'deepseek')
  delete process.env.FLOWPILOT_RETRIEVAL_PROVIDER
  process.env.FLOWPILOT_AI_PROVIDER = 'off'
  assert.equal(modelGateway(), undefined)
  assert.equal(typeof retrievalProvider()?.rank, 'function')
  process.env.FLOWPILOT_AI_PROVIDER = 'local'
  process.env.FLOWPILOT_MODEL_PORT = '1234'
  process.env.FLOWPILOT_MODEL_NAME = 'test-model'
  assert.deepEqual(modelGateway(), { port: 1234, model: 'test-model' })
  delete process.env.FLOWPILOT_AI_PROVIDER
  delete process.env.FLOWPILOT_MODEL_PORT
  process.env.DEEPSEEK_API_KEY = ' '
  assert.equal(modelGateway(), undefined)
  assert.ok(retrievalProvider())
  process.env.DASHSCOPE_API_KEY = ' '
  assert.equal(retrievalProvider(), undefined)
  process.env.FLOWPILOT_RETRIEVAL_PROVIDER = 'dashscope'
  assert.throws(retrievalProvider, /百炼/)
})
