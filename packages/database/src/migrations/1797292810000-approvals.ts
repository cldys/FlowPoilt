import type { MigrationInterface, QueryRunner } from 'typeorm'

export class Approvals1797292810000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
      CREATE TABLE approvals (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        workflow_id uuid NOT NULL,
        revision integer NOT NULL,
        submitter_id uuid NOT NULL REFERENCES users(id),
        submitted_at timestamptz NOT NULL DEFAULT now(),
        report jsonb,
        status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
        reviewer_id uuid REFERENCES users(id),
        decided_at timestamptz,
        comment text NOT NULL DEFAULT '' CHECK (length(comment)<=500),
        UNIQUE(workflow_id,revision),
        FOREIGN KEY(workflow_id,revision) REFERENCES workflow_versions(workflow_id,revision),
        CHECK ((status='PENDING' AND reviewer_id IS NULL AND decided_at IS NULL AND comment='')
          OR (status<>'PENDING' AND reviewer_id IS NOT NULL AND reviewer_id<>submitter_id AND decided_at IS NOT NULL)),
        CHECK (status<>'REJECTED' OR length(trim(comment))>0)
      );
      CREATE INDEX approvals_queue ON approvals(status,submitted_at DESC);
      CREATE UNIQUE INDEX approval_decision_once ON audit_events(resource_id)
        WHERE resource_type='approval' AND action IN ('approval.approved','approval.rejected');
      CREATE FUNCTION protect_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM approvals WHERE workflow_id=OLD.workflow_id AND revision=OLD.revision) THEN
          RAISE EXCEPTION 'submitted snapshot is immutable';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER immutable_snapshot BEFORE UPDATE ON workflow_versions
        FOR EACH ROW EXECUTE FUNCTION protect_snapshot();
    `)
  }
  async down(r: QueryRunner) {
    await r.query(`
      DROP TRIGGER immutable_snapshot ON workflow_versions;
      DROP FUNCTION protect_snapshot();
      DROP INDEX approval_decision_once;
      DROP TABLE approvals;
    `)
  }
}
