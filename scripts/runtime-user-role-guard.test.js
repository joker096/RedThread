import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const { Client } = pg;
const root = new URL('../', import.meta.url);

test('runtime database identity cannot create privileged accounts or change existing roles through direct SQL', async () => {
  const migration = await readFile(
    new URL('server/migrations/289_block_runtime_user_role_mutation.sql', root),
    'utf8'
  );
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.prevent_runtime_user_role_change\(\)/);
  assert.match(migration, /session_user = 'vow_app_runtime_login'/);
  assert.match(migration, /pg_has_role\(session_user, 'vow_app_runtime', 'MEMBER'\)/);
  assert.match(migration, /TG_OP = 'INSERT' AND NEW\.role IS DISTINCT FROM 'member'/);
  assert.match(migration, /TG_OP = 'UPDATE' AND NEW\.role IS DISTINCT FROM OLD\.role/);
  assert.match(migration, /ERRCODE = '42501'/);
  assert.match(migration, /BEFORE INSERT OR UPDATE OF role ON public\.users/);
  assert.match(migration, /EXECUTE FUNCTION public\.prevent_runtime_user_role_change\(\)/);
  assert.doesNotMatch(migration, /SECURITY DEFINER/i);
});

test('PostgreSQL runtime login trigger blocks privilege escalation but permits ordinary member registration', {
  skip: !process.env.DATABASE_URL ? 'DATABASE_URL is not configured' : false,
  timeout: 30_000
}, async t => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  let createdLogin = false;
  const memberId = randomUUID();
  const suffix = randomUUID();
  try {
    const identity = await client.query(
      `SELECT r.rolsuper
         FROM pg_roles r
        WHERE r.rolname = session_user`
    );
    if (!identity.rows[0]?.rolsuper) {
      t.skip('integration identity cannot SET SESSION AUTHORIZATION for the isolated runtime login');
      return;
    }

    const login = await client.query(
      "SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime_login'"
    );
    if (login.rowCount === 0) {
      await client.query(
        'CREATE ROLE vow_app_runtime_login LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS'
      );
      await client.query(
        'GRANT vow_app_runtime TO vow_app_runtime_login WITH ADMIN FALSE, INHERIT TRUE, SET FALSE'
      );
      createdLogin = true;
    }
    const membership = await client.query(
      "SELECT pg_has_role('vow_app_runtime_login', 'vow_app_runtime', 'MEMBER') AS member"
    );
    assert.equal(membership.rows[0].member, true,
      'the dedicated runtime login must inherit only the DML runtime group');

    const trigger = await client.query(
      `SELECT t.tgenabled, pg_get_functiondef(t.tgfoid) AS definition
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname = 'users'
          AND t.tgname = 'users_runtime_role_change_guard'
          AND NOT t.tgisinternal`
    );
    assert.equal(trigger.rowCount, 1, 'migration 289 must install the users.role guard');
    assert.equal(trigger.rows[0].tgenabled, 'O');
    assert.match(trigger.rows[0].definition, /session_user = 'vow_app_runtime_login'/);

    await client.query('SET SESSION AUTHORIZATION vow_app_runtime_login');
    await assert.rejects(
      client.query(
        "INSERT INTO public.users (id, email, role) VALUES ($1, $2, 'moderator')",
        [randomUUID(), `blocked-moderator-${suffix}@example.invalid`]
      ),
      error => error.code === '42501'
    );
    await assert.rejects(
      client.query(
        "INSERT INTO public.users (id, email, role) VALUES ($1, $2, 'admin')",
        [randomUUID(), `blocked-admin-${suffix}@example.invalid`]
      ),
      error => error.code === '42501'
    );
    await client.query(
      "INSERT INTO public.users (id, email, role) VALUES ($1, $2, 'member')",
      [memberId, `allowed-member-${suffix}@example.invalid`]
    );
    await assert.rejects(
      client.query("UPDATE public.users SET role = 'moderator' WHERE id = $1", [memberId]),
      error => error.code === '42501'
    );
    const persisted = await client.query(
      'SELECT role FROM public.users WHERE id = $1',
      [memberId]
    );
    assert.equal(persisted.rows[0]?.role, 'member',
      'ordinary runtime registration remains possible and cannot be promoted');
  } finally {
    await client.query('RESET SESSION AUTHORIZATION').catch(() => {});
    await client.query('DELETE FROM public.users WHERE id = $1', [memberId]).catch(() => {});
    if (createdLogin) {
      await client.query('REVOKE vow_app_runtime FROM vow_app_runtime_login').catch(() => {});
      await client.query('DROP ROLE IF EXISTS vow_app_runtime_login').catch(() => {});
    }
    await client.end();
  }
});
