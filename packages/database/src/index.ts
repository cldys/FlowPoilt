import 'reflect-metadata'
import { DataSource } from 'typeorm'
import type { Config } from '@flowpilot/config'

export function createDatabase(config: Config) {
  return new DataSource({
    type: 'postgres',
    host: config.DB_HOST,
    port: config.DB_PORT,
    username: config.DB_USER,
    password: config.DB_PASSWORD,
    database: config.DB_NAME,
    synchronize: false,
    migrationsRun: false,
    connectTimeoutMS: 1500,
    extra: { max: 8, connectionTimeoutMillis: 1500 },
    logging: false,
  })
}
