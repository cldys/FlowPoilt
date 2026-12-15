import type { MigrationInterface, QueryRunner } from 'typeorm'

export class SimulationRuns1797292805000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
      CREATE TABLE simulation_runs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        workflow_id uuid NOT NULL REFERENCES workflows(id),
        name text NOT NULL,
        version integer NOT NULL DEFAULT 0 CHECK(version>=0),
        definition_snapshot jsonb NOT NULL,
        initial_state jsonb NOT NULL,
        events jsonb NOT NULL,
        state jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX simulation_runs_workflow_idx ON simulation_runs(workflow_id,created_at DESC,id DESC);
    `)
  }
  async down(r: QueryRunner) {
    await r.query('DROP TABLE simulation_runs')
  }
}
