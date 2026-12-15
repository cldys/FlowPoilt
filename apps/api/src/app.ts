import { Module, Controller, Get, ServiceUnavailableException } from '@nestjs/common'
import { JwtModule } from '@nestjs/jwt'
import { AuthController, SessionGuard } from './auth'
import { WorkflowController, ActivityController } from './workflows'
import { Services } from './services'
import { RuntimeController } from './runtime'
import { RecordsController } from './records'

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
  controllers: [
    HealthController,
    AuthController,
    WorkflowController,
    ActivityController,
    RuntimeController,
    RecordsController,
  ],
  providers: [Services, SessionGuard],
})
export class AppModule {}
