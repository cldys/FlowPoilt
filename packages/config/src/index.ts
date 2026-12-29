import { z } from 'zod'

const port = z.coerce.number().int().min(1).max(65535)
const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.enum(['127.0.0.1', '0.0.0.0']).default('127.0.0.1'),
  API_PORT: port.default(4187),
  DB_HOST: z.string().min(1),
  DB_PORT: port,
  DB_USER: z.string().min(1),
  DB_NAME: z.string().min(1),
  DB_PASSWORD: z.string().min(1),
  REDIS_HOST: z.string().min(1),
  REDIS_PORT: port,
  JWT_SECRET: z.string().min(32),
  DEMO_PASSWORD: z.string().min(12).optional(),
})
export type Config = z.infer<typeof configSchema>
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = configSchema.safeParse(env)
  if (!result.success)
    throw new Error(
      '配置缺失或无效：' + result.error.issues.map((i) => i.path.join('.')).join(', '),
    )
  return result.data
}
export const redisOptions = (config: Config) => ({
  host: config.REDIS_HOST,
  port: config.REDIS_PORT,
  connectTimeout: 1500,
})
export const heartbeatKey = (config: Config) => 'flowpilot:worker:ready:' + config.DB_NAME
