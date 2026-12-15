import type { MigrationInterface, QueryRunner } from 'typeorm'
export class Scenes1797292813000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
CREATE TABLE scenario_sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner text NOT NULL, code text NOT NULL,
 seed jsonb NOT NULL, draft jsonb NOT NULL, generation int NOT NULL DEFAULT 1,
 revision int NOT NULL DEFAULT 0, run_id uuid, touched timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(owner,code), UNIQUE(id,generation)
);
CREATE INDEX scenario_expiry ON scenario_sessions(touched);
ALTER TABLE simulation_runs ALTER COLUMN workflow_id DROP NOT NULL,
 ADD COLUMN scene_id uuid, ADD COLUMN generation int, ADD COLUMN scene_meta jsonb,
 ADD CONSTRAINT scene_scope CHECK (
 (workflow_id IS NOT NULL AND scene_id IS NULL AND generation IS NULL AND scene_meta IS NULL)
 OR (workflow_id IS NULL AND scene_id IS NOT NULL AND generation IS NOT NULL AND scene_meta IS NOT NULL)),
 ADD CONSTRAINT scene_owner FOREIGN KEY(scene_id,generation) REFERENCES scenario_sessions(id,generation) ON DELETE CASCADE;
CREATE INDEX scene_runs ON simulation_runs(scene_id,generation,created_at DESC) WHERE scene_id IS NOT NULL;
CREATE TABLE scenario_receipts (
 scene_id uuid REFERENCES scenario_sessions(id) ON DELETE CASCADE,
 key uuid, signature text NOT NULL, response jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(scene_id,key)
);
`)
  }
  async down(r: QueryRunner) {
    await r.query(`
DROP TABLE scenario_receipts;
DELETE FROM simulation_runs WHERE scene_id IS NOT NULL;
ALTER TABLE simulation_runs DROP CONSTRAINT scene_owner, DROP CONSTRAINT scene_scope, DROP COLUMN scene_id, DROP COLUMN generation, DROP COLUMN scene_meta, ALTER COLUMN workflow_id SET NOT NULL;
DROP TABLE scenario_sessions;
`)
  }
}
