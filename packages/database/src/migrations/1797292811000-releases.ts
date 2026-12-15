import type { MigrationInterface, QueryRunner } from 'typeorm'

export class Releases1797292811000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
      ALTER TABLE approvals ADD CONSTRAINT approved_version UNIQUE(workflow_id,revision,status);
      CREATE TABLE releases (
        workflow_id uuid NOT NULL, revision integer NOT NULL,
        approval_status text NOT NULL DEFAULT 'APPROVED' CHECK(approval_status='APPROVED'),
        publisher_id uuid NOT NULL REFERENCES users(id),
        published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY(workflow_id,revision),
        FOREIGN KEY(workflow_id,revision,approval_status) REFERENCES approvals(workflow_id,revision,status)
      );
      ALTER TABLE workflows ADD COLUMN published_revision integer,
        ADD FOREIGN KEY(id,published_revision) REFERENCES releases(workflow_id,revision);
      ALTER TABLE executions ADD COLUMN published_revision integer CHECK(published_revision=revision),
        ADD FOREIGN KEY(workflow_id,published_revision) REFERENCES releases(workflow_id,revision);
      CREATE INDEX executions_workflow_revision ON executions(workflow_id,revision,created_at DESC);
    `)
  }
  async down(r: QueryRunner) {
    await r.query(`
      DROP INDEX executions_workflow_revision;
      ALTER TABLE executions DROP COLUMN published_revision;
      ALTER TABLE workflows DROP COLUMN published_revision;
      DROP TABLE releases;
      ALTER TABLE approvals DROP CONSTRAINT approved_version;
    `)
  }
}
