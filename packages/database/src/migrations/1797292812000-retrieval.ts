import type { MigrationInterface, QueryRunner } from 'typeorm'

export class Retrieval1797292812000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
      ALTER TABLE knowledge_docs ADD COLUMN cloud boolean NOT NULL DEFAULT false;
      ALTER TABLE knowledge_chunks ADD COLUMN embedding_v4 vector(512);
      CREATE TABLE knowledge_calls (
        id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id),
        kind text NOT NULL CHECK(kind IN ('index','query','rerank')), model text NOT NULL,
        provider_id text, tokens integer CHECK(tokens>=0), elapsed_ms integer NOT NULL,
        status text NOT NULL CHECK(status IN ('completed','failed')),created_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX knowledge_calls_owner ON knowledge_calls(owner_id,created_at DESC);
    `)
  }
  async down(r: QueryRunner) {
    await r.query(
      'DROP TABLE knowledge_calls; ALTER TABLE knowledge_chunks DROP COLUMN embedding_v4; ALTER TABLE knowledge_docs DROP COLUMN cloud',
    )
  }
}
