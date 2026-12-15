import type { MigrationInterface, QueryRunner } from 'typeorm'
export class Knowledge1797292809000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
 CREATE EXTENSION IF NOT EXISTS vector;
 CREATE TABLE knowledge_docs(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_id uuid NOT NULL REFERENCES users(id),
 title text NOT NULL,body text NOT NULL,visibility text NOT NULL CHECK(visibility IN ('public','private')),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','ready','failed')),created_at timestamptz NOT NULL DEFAULT now());
 CREATE INDEX knowledge_jobs ON knowledge_docs(created_at) WHERE status='pending';
 CREATE TABLE knowledge_chunks(
 document_id uuid REFERENCES knowledge_docs(id) ON DELETE CASCADE,ordinal int, passage text NOT NULL,
 terms tsvector NOT NULL,embedding vector(384) NOT NULL,PRIMARY KEY(document_id,ordinal));
 CREATE INDEX knowledge_terms ON knowledge_chunks USING gin(terms);
 `)
  }
  async down(r: QueryRunner) {
    await r.query('DROP TABLE knowledge_chunks,knowledge_docs')
  }
}
