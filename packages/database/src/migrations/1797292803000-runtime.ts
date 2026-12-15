import type { MigrationInterface, QueryRunner } from 'typeorm'
export class Runtime1797292803000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
 CREATE TABLE demo_customers(
   owner_id uuid REFERENCES users(id),user_id text,name text NOT NULL,is_member boolean NOT NULL,
   level int NOT NULL,points bigint NOT NULL DEFAULT 0,registered_at timestamptz NOT NULL DEFAULT now(),
   last_login timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(owner_id,user_id));
 CREATE VIEW demo_profiles AS SELECT * FROM
 (VALUES ('U01','访客一',false,0),('U02','会员二',true,2),('U03','会员三',true,3),
 ('U04','会员四',true,4),('U05','会员五',true,5)) AS d(code,name,member,level);
 INSERT INTO demo_customers(owner_id,user_id,name,is_member,level)
 SELECT id,d.code,d.name,d.member,d.level FROM users CROSS JOIN demo_profiles d;
 CREATE TABLE demo_orders(
   owner_id uuid,order_id text,user_id text NOT NULL,paid_amount_fen int NOT NULL CHECK(paid_amount_fen>=0),
   paid_at timestamptz NOT NULL,PRIMARY KEY(owner_id,order_id),
   FOREIGN KEY(owner_id,user_id) REFERENCES demo_customers(owner_id,user_id));
 CREATE INDEX demo_orders_by_customer ON demo_orders(owner_id,user_id,paid_at);
 CREATE TABLE demo_inventory(workflow_id uuid REFERENCES workflows(id),template text,
   remaining int NOT NULL CHECK(remaining>=0),PRIMARY KEY(workflow_id,template));
 CREATE TABLE executions(
   id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL,workflow_id uuid NOT NULL,revision int NOT NULL,
   user_id text NOT NULL,event_id text NOT NULL,event jsonb NOT NULL,received int NOT NULL DEFAULT 1,
   status text NOT NULL DEFAULT 'READY' CHECK(status IN ('READY','WAITING','RETRYING','SUCCEEDED','FAILED','CANCELLED')),
   node_id text,outputs jsonb NOT NULL DEFAULT '{}',version int NOT NULL DEFAULT 0,attempt int NOT NULL DEFAULT 0,
   available_at timestamptz DEFAULT now(),reason text,created_at timestamptz NOT NULL DEFAULT now(),
   updated_at timestamptz NOT NULL DEFAULT now(),UNIQUE(workflow_id,event_id),
   FOREIGN KEY(workflow_id,revision) REFERENCES workflow_versions(workflow_id,revision),
   FOREIGN KEY(owner_id,user_id) REFERENCES demo_customers(owner_id,user_id));
 CREATE INDEX executions_owner ON executions(owner_id,created_at DESC);
 CREATE TABLE execution_events(
   execution_id uuid REFERENCES executions(id),seq int,kind text NOT NULL,payload jsonb NOT NULL,
   created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(execution_id,seq));
 CREATE TABLE node_executions(
   execution_id uuid REFERENCES executions(id),version int,node_id text NOT NULL,node_type text NOT NULL,
   attempt int NOT NULL,status text NOT NULL,input jsonb NOT NULL,output jsonb,port text,next_node text,
   action_key text,error text,started_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz NOT NULL DEFAULT clock_timestamp(),
   PRIMARY KEY(execution_id,version));
 CREATE TABLE demo_actions(
   execution_id uuid REFERENCES executions(id),node_id text,action_key text NOT NULL UNIQUE,workflow_id uuid NOT NULL REFERENCES workflows(id),
   user_id text NOT NULL,kind text NOT NULL CHECK(kind IN ('coupon','points','sms')),template text,limit_key text,
   amount int,message text,outcome text NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
   PRIMARY KEY(execution_id,node_id));
 CREATE UNIQUE INDEX demo_coupon_limit ON demo_actions(workflow_id,user_id,template,limit_key)
 WHERE kind='coupon' AND outcome='已发放';
 `)
  }
  async down(r: QueryRunner) {
    await r.query(
      'DROP TABLE demo_actions,node_executions,execution_events,executions,demo_inventory,demo_orders,demo_customers; DROP VIEW demo_profiles',
    )
  }
}
