import { createApp } from './bootstrap'
import { Services } from './services'
async function main() {
  const app = await createApp()
  app.enableShutdownHooks()
  const bind = process.env.FLOWPILOT_PORTFOLIO === '1' ? '0.0.0.0' : '127.0.0.1'
  await app.listen(app.get(Services).config.API_PORT, bind)
}
void main()
