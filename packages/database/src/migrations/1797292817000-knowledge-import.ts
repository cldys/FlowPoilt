import type { MigrationInterface, QueryRunner } from 'typeorm'

export class KnowledgeImport1797292817000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
      ALTER TABLE knowledge_docs
        DROP CONSTRAINT knowledge_docs_status_check,
        ADD CONSTRAINT knowledge_docs_status_check
          CHECK(status IN ('pending','embedding','indexing','ready','failed')),
        ADD COLUMN batch_id uuid,
        ADD COLUMN replaces_id uuid UNIQUE REFERENCES knowledge_docs(id) ON DELETE CASCADE,
        ADD COLUMN error text;
      CREATE INDEX knowledge_batches ON knowledge_docs(batch_id) WHERE batch_id IS NOT NULL;
      DROP INDEX knowledge_jobs;
      CREATE INDEX knowledge_jobs ON knowledge_docs(created_at,id)
        WHERE status IN ('pending','embedding','indexing');

      -- A deleted document can still have an in-flight request. Keep its slot until that
      -- request returns, or until the lease expires after a worker crash.
      CREATE TABLE knowledge_index_leases(
        token uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        document_id uuid UNIQUE REFERENCES knowledge_docs(id) ON DELETE SET NULL,
        expires_at timestamptz NOT NULL
      )
    `)
  }

  async down(r: QueryRunner) {
    // An old worker cannot safely finish an interrupted import or a replacement.
    await r.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM knowledge_docs WHERE replaces_id IS NOT NULL
                   OR status IN ('embedding','indexing') OR (batch_id IS NOT NULL AND status='pending'))
        THEN RAISE EXCEPTION '请先处理未完成的导入和替换任务'; END IF;
        IF EXISTS (SELECT 1 FROM knowledge_chunks WHERE ordinal > 300)
        THEN RAISE EXCEPTION '旧版无法核对超过 300 个片段的长文档，请保留新版或使用升级前备份恢复'; END IF;
      END $$;
      DROP TABLE knowledge_index_leases;
      DROP INDEX knowledge_jobs;
      CREATE INDEX knowledge_jobs ON knowledge_docs(created_at) WHERE status='pending';
      ALTER TABLE knowledge_docs
        DROP CONSTRAINT knowledge_docs_status_check,
        ADD CONSTRAINT knowledge_docs_status_check CHECK(status IN ('pending','ready','failed')),
        DROP COLUMN error, DROP COLUMN replaces_id, DROP COLUMN batch_id
    `)
  }
}
