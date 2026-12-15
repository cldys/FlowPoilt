// Local demo only. Never import a workstation configuration file.
const { randomBytes } = require('node:crypto')
const { readFileSync } = require('node:fs')
const mode = process.argv[2]
Object.assign(process.env, {
  NODE_ENV: 'development',
  DB_HOST: '/var/run/postgresql',
  DB_NAME: 'flowpilot_portfolio',
  DB_USER: 'postgres',
  DB_PASSWORD: 'socket-only',
  JWT_SECRET: randomBytes(32).toString('hex'),
  DB_PORT: '5432',
  REDIS_HOST: 'redis',
  REDIS_PORT: '6379',
  API_PORT: '4187',
  FLOWPILOT_PORTFOLIO: '1',
  FLOWPILOT_AI_PROVIDER: 'off',
  FLOWPILOT_RETRIEVAL_PROVIDER: 'off',
})
if (mode === 'api' || mode === 'worker') require('../apps/' + mode + '/dist/main.js')
else if (mode === 'migrate' || mode === 'seed') {
  if (mode === 'seed') process.env.DEMO_PASSWORD = readFileSync(0, 'utf8').trim()
  require('../packages/database/dist/cli.js')
} else throw Error('Unknown service')
