import type { MigrationInterface, QueryRunner } from 'typeorm'

export class KnowledgeTurns1797292816000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
      CREATE TABLE knowledge_turns(
        owner_id uuid NOT NULL REFERENCES users(id),
        id uuid NOT NULL,
        session_id uuid NOT NULL,
        position integer NOT NULL CHECK(position > 0),
        question text NOT NULL,
        document_id uuid,
        sources jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(owner_id, id),
        UNIQUE(owner_id, session_id, position)
      )`)
  }

  async down(r: QueryRunner) {
    await r.query('DROP TABLE knowledge_turns')
  }
}
