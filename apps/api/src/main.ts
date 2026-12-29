import { createApp } from './bootstrap'
import { Services } from './services'
async function main() {
  const app = await createApp()
  app.enableShutdownHooks()
  const { API_HOST, API_PORT } = app.get(Services).config
  await app.listen(API_PORT, API_HOST)
}
void main()
