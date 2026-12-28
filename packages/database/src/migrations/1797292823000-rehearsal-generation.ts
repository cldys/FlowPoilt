import type { MigrationInterface, QueryRunner } from 'typeorm'

export class RehearsalGeneration1797292823000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
      CREATE TABLE rehearsal_generation_requests(
        workflow_id uuid NOT NULL REFERENCES workflows(id),
        request_id uuid NOT NULL,
        request_hash text NOT NULL,
        message_id uuid NOT NULL REFERENCES ai_messages(id),
        result jsonb,
        PRIMARY KEY(workflow_id,request_id)
      )
    `)
  }

  async down(r: QueryRunner) {
    await r.query(`
      LOCK TABLE rehearsal_generation_requests IN ACCESS EXCLUSIVE MODE;
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM rehearsal_generation_requests) THEN
          RAISE EXCEPTION '已有在线生成记录，请保留记录或恢复升级前备份。';
        END IF;
      END $$;
      DROP TABLE rehearsal_generation_requests
    `)
  }
}
