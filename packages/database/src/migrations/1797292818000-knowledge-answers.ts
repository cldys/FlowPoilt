import type { MigrationInterface, QueryRunner } from 'typeorm'

export class KnowledgeAnswers1797292818000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
      ALTER TABLE knowledge_turns ADD COLUMN answer jsonb, ADD COLUMN dependencies uuid[], ADD COLUMN diagnostics jsonb;
      ALTER TABLE knowledge_calls DROP CONSTRAINT knowledge_calls_kind_check,
        ADD CHECK (kind IN ('index','query','rerank','answer','verify','rewrite'));
    `)
  }

  async down(r: QueryRunner) {
    await r.query(`
      DELETE FROM knowledge_calls WHERE kind IN ('answer','verify','rewrite');
      ALTER TABLE knowledge_calls DROP CONSTRAINT knowledge_calls_kind_check,
        ADD CHECK (kind IN ('index','query','rerank'));
      ALTER TABLE knowledge_turns DROP COLUMN answer, DROP COLUMN dependencies, DROP COLUMN diagnostics;
    `)
  }
}
