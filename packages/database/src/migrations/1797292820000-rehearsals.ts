import type { MigrationInterface, QueryRunner } from 'typeorm'

export class Rehearsals1797292820000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
      CREATE TABLE rehearsal_sets (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        workflow_id uuid NOT NULL REFERENCES workflows(id),
        set_id uuid NOT NULL,
        version integer NOT NULL CHECK (version > 0),
        request_id uuid NOT NULL,
        request_hash text NOT NULL,
        name text NOT NULL,
        brief text NOT NULL,
        scenes jsonb NOT NULL CHECK (jsonb_array_length(scenes) BETWEEN 1 AND 50),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        UNIQUE (workflow_id, request_id),
        UNIQUE (workflow_id, id),
        UNIQUE (set_id, version)
      );
      CREATE INDEX rehearsal_sets_history ON rehearsal_sets(workflow_id, created_at DESC, id DESC);

      CREATE TABLE rehearsal_runs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        workflow_id uuid NOT NULL,
        set_version_id uuid NOT NULL,
        request_id uuid NOT NULL,
        request_hash text NOT NULL,
        version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
        definition_snapshot jsonb NOT NULL,
        scene_ids jsonb NOT NULL,
        scope text NOT NULL CHECK (scope IN ('full','partial','debug')),
        results jsonb NOT NULL,
        total integer NOT NULL CHECK (total BETWEEN 1 AND 50),
        completed integer NOT NULL CHECK (completed BETWEEN 0 AND total),
        failed integer NOT NULL CHECK (failed >= 0),
        different integer NOT NULL CHECK (different >= 0),
        observed integer NOT NULL CHECK (observed >= 0),
        done boolean NOT NULL CHECK (done = (completed = total)),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        UNIQUE (workflow_id, request_id),
        FOREIGN KEY (workflow_id, set_version_id) REFERENCES rehearsal_sets(workflow_id, id),
        CHECK (total = jsonb_array_length(scene_ids) AND total = jsonb_array_length(results)),
        CHECK (failed + different + observed <= completed)
      );
      CREATE INDEX rehearsal_runs_history ON rehearsal_runs(workflow_id, created_at DESC, id DESC);
      CREATE INDEX rehearsal_runs_for_set ON rehearsal_runs(set_version_id, created_at DESC, id DESC);
    `)
  }
  async down(r: QueryRunner) {
    await r.query(`
      LOCK TABLE rehearsal_runs, rehearsal_sets IN ACCESS EXCLUSIVE MODE;
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM rehearsal_sets) THEN
          RAISE EXCEPTION '已有活动预演数据，不能撤回此迁移。请保留新表或恢复升级前的成套备份。';
        END IF;
      END $$;
      DROP TABLE rehearsal_runs, rehearsal_sets;
    `)
  }
}
