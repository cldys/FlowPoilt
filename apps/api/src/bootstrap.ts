import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Request, Response, NextFunction } from 'express'
import { AppModule } from './app'

export async function createApp() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: process.env.NODE_ENV === 'test' ? false : undefined,
  })
  app.setGlobalPrefix('api')
  app.useBodyParser('json', { limit: '2mb' })
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store')
    if (!['GET', 'HEAD'].includes(req.method) && req.header('X-FlowPilot') !== 'web') {
      res.status(403).json({ message: '请求来源不受支持' })
      return
    }
    next()
  })
  return app
}
