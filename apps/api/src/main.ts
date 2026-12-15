import { createApp } from './bootstrap'
import { Services } from './services'
async function main() {
  const app = await createApp()
  app.enableShutdownHooks()
  await app.listen(app.get(Services).config.API_PORT, '127.0.0.1')
}
void main()
