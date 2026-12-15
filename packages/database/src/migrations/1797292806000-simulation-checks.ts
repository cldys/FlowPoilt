import type { MigrationInterface, QueryRunner } from 'typeorm'
export class SimulationChecks1797292806000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(
      'ALTER TABLE simulation_runs ADD COLUMN expected jsonb, ADD COLUMN assertions jsonb',
    )
  }
  async down(r: QueryRunner) {
    await r.query('ALTER TABLE simulation_runs DROP COLUMN assertions, DROP COLUMN expected')
  }
}
