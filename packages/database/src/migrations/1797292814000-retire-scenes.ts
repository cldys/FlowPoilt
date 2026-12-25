import type { MigrationInterface, QueryRunner } from 'typeorm'
import { Scenes1797292813000 } from './1797292813000-scenes'

export class RetireScenes1797292814000 implements MigrationInterface {
  async up(r: QueryRunner) {
    // The original reverse migration removes only scene-owned runs and restores workflow_id NOT NULL.
    await new Scenes1797292813000().down(r)
  }

  async down(r: QueryRunner) {
    // Restore the old schema with empty sessions. Prior progress requires a backup.
    await new Scenes1797292813000().up(r)
  }
}
