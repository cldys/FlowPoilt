import type { MigrationInterface, QueryRunner } from 'typeorm'
export class PrivateWorkflows1797292801000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
      CREATE TABLE workflows (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id uuid NOT NULL REFERENCES users(id),
        title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 80),
        brief text NOT NULL DEFAULT '' CHECK(length(brief)<=2000),
        revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX workflows_owner_idx ON workflows(owner_id, updated_at DESC, id DESC);
    `)
  }
  async down(r: QueryRunner) {
    await r.query('DROP TABLE workflows')
  }
}
