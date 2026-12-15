import type { MigrationInterface, QueryRunner } from 'typeorm'
export class RuntimeOutbox1797292804000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
 CREATE TABLE execution_outbox(
   execution_id uuid REFERENCES executions(id),version int,available_at timestamptz NOT NULL,
   lease_until timestamptz,attempts int NOT NULL DEFAULT 0,done_at timestamptz,
   PRIMARY KEY(execution_id,version));
 CREATE INDEX execution_outbox_due ON execution_outbox(available_at) WHERE done_at IS NULL;
 CREATE FUNCTION schedule_execution_step() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
   IF TG_OP='UPDATE' THEN
     UPDATE execution_outbox SET done_at=clock_timestamp() WHERE execution_id=NEW.id AND version=OLD.version;
   END IF;
   IF NEW.status IN ('READY','WAITING','RETRYING') THEN
     INSERT INTO execution_outbox(execution_id,version,available_at) VALUES(NEW.id,NEW.version,NEW.available_at);
   END IF;
   RETURN NEW;
 END $$;
 CREATE TRIGGER execution_step AFTER INSERT OR UPDATE OF version ON executions
   FOR EACH ROW EXECUTE FUNCTION schedule_execution_step();
 INSERT INTO execution_outbox(execution_id,version,available_at)
   SELECT id,version,available_at FROM executions WHERE status IN ('READY','WAITING','RETRYING');
 `)
  }
  async down(r: QueryRunner) {
    await r.query(
      'DROP TRIGGER execution_step ON executions; DROP FUNCTION schedule_execution_step(); DROP TABLE execution_outbox',
    )
  }
}
