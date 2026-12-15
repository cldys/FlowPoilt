import type { MigrationInterface, QueryRunner } from 'typeorm'
export class Copilot1797292807000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
CREATE TABLE ai_sessions(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workflow_id uuid NOT NULL REFERENCES workflows(id),
 owner_id uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX ai_sessions_owner ON ai_sessions(owner_id,workflow_id);
CREATE TABLE ai_messages(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),session_id uuid NOT NULL REFERENCES ai_sessions(id),
 revision int NOT NULL, instruction text NOT NULL, source text NOT NULL,
 status text NOT NULL DEFAULT 'streaming', answer text, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX ai_history ON ai_messages(session_id,created_at DESC);
CREATE TABLE ai_tools(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,message_id uuid NOT NULL REFERENCES ai_messages(id),
 tool text NOT NULL, status text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE ai_calls(
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id),message_id uuid REFERENCES ai_messages(id),
 execution_id uuid REFERENCES executions(id), node_id text, attempt int NOT NULL,
 model text NOT NULL,prompt_version text NOT NULL,provider_id text,status text NOT NULL,
 input_tokens bigint,output_tokens bigint,elapsed_ms int NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(num_nonnulls(message_id,execution_id)=1));
CREATE INDEX ai_calls_owner ON ai_calls(owner_id,created_at DESC);
`)
  }
  async down(r: QueryRunner) {
    await r.query('DROP TABLE ai_calls,ai_tools,ai_messages,ai_sessions')
  }
}
