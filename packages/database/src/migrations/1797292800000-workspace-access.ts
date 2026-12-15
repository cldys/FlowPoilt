import type { MigrationInterface, QueryRunner } from 'typeorm'

export class WorkspaceAccess1797292800000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text UNIQUE NOT NULL CHECK (email=lower(email)),
        display_name text NOT NULL,
        password_hash text NOT NULL,
        active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE roles (
        code text PRIMARY KEY,
        name text NOT NULL
      );
      CREATE TABLE permissions (code text PRIMARY KEY);
      CREATE TABLE user_roles (
        user_id uuid REFERENCES users(id) ON DELETE CASCADE,
        role_code text REFERENCES roles(code),
        PRIMARY KEY(user_id,role_code)
      );
      CREATE TABLE role_permissions (
        role_code text REFERENCES roles(code),
        permission_code text REFERENCES permissions(code),
        PRIMARY KEY(role_code,permission_code)
      );
      CREATE TABLE auth_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz
      );
      CREATE INDEX auth_sessions_user_idx ON auth_sessions(user_id);
      CREATE INDEX auth_sessions_expiry_idx ON auth_sessions(expires_at);
      CREATE TABLE audit_events (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        actor_id uuid REFERENCES users(id),
        action text NOT NULL,
        resource_type text NOT NULL,
        resource_id uuid,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX audit_actor_idx ON audit_events(actor_id, created_at DESC, id DESC);
      INSERT INTO roles VALUES ('operator','运营人员'),('approver','审批人员'),('admin','管理员');
      INSERT INTO permissions VALUES ('workflow:manage-own'),('approval:review'),('admin:manage');
      INSERT INTO role_permissions VALUES
        ('operator','workflow:manage-own'),('approver','approval:review'),
        ('admin','workflow:manage-own'),('admin','approval:review'),('admin','admin:manage');
    `)
  }
  async down(runner: QueryRunner) {
    await runner.query(
      'DROP TABLE audit_events,auth_sessions,user_roles,role_permissions,permissions,roles,users',
    )
  }
}
