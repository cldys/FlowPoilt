import type { MigrationInterface, QueryRunner } from 'typeorm'

export class RehearsalEvidence1797292821000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
   ALTER TABLE rehearsal_sets ADD COLUMN source_definition jsonb, ADD COLUMN generation jsonb;
   ALTER TABLE rehearsal_runs ADD COLUMN summary jsonb;
 `)
  }
  async down(r: QueryRunner) {
    await r.query(`
   LOCK TABLE rehearsal_sets,rehearsal_runs IN ACCESS EXCLUSIVE MODE;
   DO $$ BEGIN
     IF EXISTS(SELECT 1 FROM rehearsal_sets WHERE source_definition IS NOT NULL OR generation IS NOT NULL)
     OR EXISTS(SELECT 1 FROM rehearsal_runs WHERE summary IS NOT NULL) THEN
        RAISE EXCEPTION '已有新版预演证据，不能撤回，请保留记录或从升级前的备份恢复。';
     END IF;
   END $$;
   ALTER TABLE rehearsal_runs DROP COLUMN summary;
   ALTER TABLE rehearsal_sets DROP COLUMN source_definition, DROP COLUMN generation;
 `)
  }
}
