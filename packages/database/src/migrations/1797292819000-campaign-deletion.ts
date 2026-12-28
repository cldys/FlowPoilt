import type { MigrationInterface, QueryRunner } from 'typeorm'

export class CampaignDeletion1797292819000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
      ALTER TABLE workflows ADD COLUMN deleted_at timestamptz;
      CREATE VIEW active_workflows AS SELECT * FROM workflows WHERE deleted_at IS NULL
        WITH LOCAL CHECK OPTION;
    `)
  }

  async down(r: QueryRunner) {
    await r.query(`
      LOCK TABLE workflows IN ACCESS EXCLUSIVE MODE;
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM workflows WHERE deleted_at IS NOT NULL) THEN
          RAISE EXCEPTION '存在已删除的营销活动，不能撤回删除标记';
        END IF;
      END $$;
      DROP VIEW active_workflows;
      ALTER TABLE workflows DROP COLUMN deleted_at;
    `)
  }
}
