import { Module, Controller, Get, ServiceUnavailableException } from '@nestjs/common'
import { JwtModule } from '@nestjs/jwt'
import { AuthController, SessionGuard } from './auth'
import { WorkflowController, ActivityController } from './workflows'
import { ApprovalController } from './approvals'
import { Services } from './services'
import { RuntimeController } from './runtime'
import { RecordsController } from './records'
import { KnowledgeController } from './knowledge'
import { CopilotController } from './copilot'
import { ScenariosController, ScenarioGuard } from './scenarios/controller'
import { SimulationsController } from './simulations'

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
    ApprovalController,
    RuntimeController,
    RecordsController,
    SimulationsController,
    ScenariosController,
    CopilotController,
    KnowledgeController,
  ],
  providers: [Services, SessionGuard, ScenarioGuard],
})
export class AppModule {}
