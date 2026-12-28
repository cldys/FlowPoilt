import 'reflect-metadata'
import { RehearsalGeneration1797292823000 } from './migrations/1797292823000-rehearsal-generation'
import { RehearsalReviews1797292822000 } from './migrations/1797292822000-rehearsal-reviews'
import { RehearsalEvidence1797292821000 } from './migrations/1797292821000-rehearsal-evidence'
import { Rehearsals1797292820000 } from './migrations/1797292820000-rehearsals'
import { CampaignDeletion1797292819000 } from './migrations/1797292819000-campaign-deletion'
import { KnowledgeAnswers1797292818000 } from './migrations/1797292818000-knowledge-answers'
import { KnowledgeImport1797292817000 } from './migrations/1797292817000-knowledge-import'
import { KnowledgeTurns1797292816000 } from './migrations/1797292816000-knowledge-turns'
import { CallDiagnostics1797292815000 } from './migrations/1797292815000-call-diagnostics'
import { RetireScenes1797292814000 } from './migrations/1797292814000-retire-scenes'
import { Scenes1797292813000 } from './migrations/1797292813000-scenes'
import { Retrieval1797292812000 } from './migrations/1797292812000-retrieval'
export * from './dashscope'
import { Releases1797292811000 } from './migrations/1797292811000-releases'
import { Approvals1797292810000 } from './migrations/1797292810000-approvals'
import { Knowledge1797292809000 } from './migrations/1797292809000-knowledge'
export * from './knowledge'
export * from './knowledge-index'
import { Proposals1797292808000 } from './migrations/1797292808000-proposals'
import { Copilot1797292807000 } from './migrations/1797292807000-copilot'
export * from './model'
import { WorkspaceAccess1797292800000 } from './migrations/1797292800000-workspace-access'
import { PrivateWorkflows1797292801000 } from './migrations/1797292801000-private-workflows'
import { WorkflowVersions1797292802000 } from './migrations/1797292802000-workflow-versions'
import { DataSource } from 'typeorm'
import { RuntimeOutbox1797292804000 } from './migrations/1797292804000-runtime-outbox'
import { Runtime1797292803000 } from './migrations/1797292803000-runtime'
import { SimulationRuns1797292805000 } from './migrations/1797292805000-simulation-runs'
import { SimulationChecks1797292806000 } from './migrations/1797292806000-simulation-checks'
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
    migrations: [
      WorkspaceAccess1797292800000,
      PrivateWorkflows1797292801000,
      WorkflowVersions1797292802000,
      Runtime1797292803000,
      RuntimeOutbox1797292804000,
      SimulationRuns1797292805000,
      SimulationChecks1797292806000,
      Copilot1797292807000,
      Proposals1797292808000,
      Knowledge1797292809000,
      Approvals1797292810000,
      Releases1797292811000,
      Retrieval1797292812000,
      Scenes1797292813000,
      RetireScenes1797292814000,
      CallDiagnostics1797292815000,
      KnowledgeTurns1797292816000,
      KnowledgeImport1797292817000,
      KnowledgeAnswers1797292818000,
      CampaignDeletion1797292819000,
      Rehearsals1797292820000,
      RehearsalEvidence1797292821000,
      RehearsalReviews1797292822000,
      RehearsalGeneration1797292823000,
    ],
    connectTimeoutMS: 1500,
    extra: { max: 8, connectionTimeoutMillis: 1500 },
    logging: false,
  })
}

export { hashPassword, matchesPassword } from './password'
export { seedDemo } from './seed'
export * from './runtime/advance'
export * from './runtime/ai'
export * from './runtime/control'
export * from './runtime/outbox'
export * from './runtime/start'
export { EngineError } from '@flowpilot/workflow-engine'
