import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
const secret = () => randomBytes(32).toString('hex')
const lines = [
  'NODE_ENV=development',
  'DB_HOST=127.0.0.1',
  'DB_PORT=15437',
  'DB_NAME=flowpilot',
  'DB_USER=flowpilot',
  'DB_PASSWORD=' + secret(),
  'REDIS_HOST=127.0.0.1',
  'REDIS_PORT=16387',
  'JWT_SECRET=' + secret(),
  'DEMO_PASSWORD=' + secret().slice(0, 20),
]
try {
  await writeFile(new URL('../.env', import.meta.url), lines.join('\n') + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
  console.log('已生成本机开发配置。')
} catch (e) {
  if (e.code !== 'EEXIST') throw e
  console.log('保留已有 .env，未改动本机配置。')
}
