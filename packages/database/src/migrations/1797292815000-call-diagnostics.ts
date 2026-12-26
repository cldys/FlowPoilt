import type { MigrationInterface, QueryRunner } from 'typeorm'
export class CallDiagnostics1797292815000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query('ALTER TABLE ai_calls ADD COLUMN diagnostics jsonb')
  }
  async down(r: QueryRunner) {
    await r.query('ALTER TABLE ai_calls DROP COLUMN diagnostics')
  }
}
