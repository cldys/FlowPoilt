import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { AppModule } from './app'
import { Services } from './services'

async function main() {
  const app = await NestFactory.create(AppModule)
  app.setGlobalPrefix('api')
  app.enableShutdownHooks()
  await app.listen(app.get(Services).config.API_PORT, '127.0.0.1')
}
void main()
