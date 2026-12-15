import { Module, Controller, Get, ServiceUnavailableException } from '@nestjs/common'
import { JwtModule } from '@nestjs/jwt'
import { AuthController, SessionGuard } from './auth'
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

@Module({
  imports: [JwtModule.register({})],
  controllers: [HealthController, AuthController],
  providers: [Services, SessionGuard],
})
export class AppModule {}
