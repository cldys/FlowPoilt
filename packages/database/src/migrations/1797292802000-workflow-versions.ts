import type { MigrationInterface, QueryRunner } from 'typeorm'

export class WorkflowVersions1797292802000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
    CREATE TABLE workflow_versions (
      workflow_id uuid NOT NULL REFERENCES workflows(id),
      revision integer NOT NULL CHECK(revision>0),
      title text NOT NULL,
      brief text NOT NULL,
      definition jsonb NOT NULL,
      layout jsonb NOT NULL,
      viewport jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(workflow_id,revision)
    );
    INSERT INTO workflow_versions (workflow_id,revision,title,brief,definition,layout,created_at)
    SELECT id,revision,title,brief,'{"schemaVersion":1,"nodes":[],"edges":[]}'::jsonb,'{}'::jsonb,updated_at FROM workflows;
   `)
  }
  async down(r: QueryRunner) {
    await r.query('DROP TABLE workflow_versions')
  }
}
