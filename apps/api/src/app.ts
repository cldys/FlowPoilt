import { Module, Controller, Get, ServiceUnavailableException } from '@nestjs/common'
import { Services } from './services'

@Controller()
class HealthController {
  constructor(private readonly services: Services) {}
  @Get('health')
  async health() {
    const state = await this.services.health()
    if (!state.ready) throw new ServiceUnavailableException(state)
    return state
  }
}

@Module({ controllers: [HealthController], providers: [Services] })
export class AppModule {}
