import type { MigrationInterface, QueryRunner } from 'typeorm'

export class RehearsalReviews1797292822000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
 CREATE TABLE rehearsal_reviews(
   id bigserial PRIMARY KEY, run_id uuid NOT NULL REFERENCES rehearsal_runs(id),
   request_id uuid NOT NULL, input_key text NOT NULL, entry jsonb NOT NULL,
   UNIQUE(run_id,request_id)
 );
 CREATE INDEX rehearsal_review_history ON rehearsal_reviews(run_id,id);
 `)
  }
  async down(r: QueryRunner) {
    await r.query(`
   LOCK TABLE rehearsal_reviews IN ACCESS EXCLUSIVE MODE;
   DO $$ BEGIN
     IF EXISTS(SELECT 1 FROM rehearsal_reviews) THEN
        RAISE EXCEPTION '已记录运营决定，不能撤回，请保留记录或从升级前的备份恢复。';
     END IF;
   END $$;
   DROP TABLE rehearsal_reviews;
 `)
  }
}
