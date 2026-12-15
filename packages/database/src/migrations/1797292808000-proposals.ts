import type { MigrationInterface, QueryRunner } from 'typeorm'
export class Proposals1797292808000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query('ALTER TABLE ai_messages ADD COLUMN proposal jsonb, ADD COLUMN decision text')
  }
  async down(r: QueryRunner) {
    await r.query('ALTER TABLE ai_messages DROP COLUMN proposal,DROP COLUMN decision')
  }
}
