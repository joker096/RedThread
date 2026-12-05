import test from 'node:test';
import assert from 'node:assert/strict';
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
  assert.match(migration, /TG_OP = 'INSERT' AND NEW\.role IS DISTINCT FROM 'member'/);
  assert.match(migration, /TG_OP = 'UPDATE' AND NEW\.role IS DISTINCT FROM OLD\.role/);
  assert.match(migration, /pg_has_role\(session_user, 'vow_app_runtime', 'MEMBER'\)/);
  assert.match(migration, /RAISE EXCEPTION 'application runtime may only create member accounts'/);
  assert.match(migration, /RAISE EXCEPTION 'application runtime cannot change account roles'/);
  assert.match(migration, /ERRCODE = '42501'/);
  assert.match(migration, /BEFORE INSERT OR UPDATE OF role ON public\.users/);
  assert.match(migration, /EXECUTE FUNCTION public\.prevent_runtime_user_role_change\(\)/);
  assert.doesNotMatch(migration, /SECURITY DEFINER/i);
});

test('PostgreSQL installs the runtime role-change guard on users.role', {
  skip: !process.env.DATABASE_URL ? 'DATABASE_URL is not configured' : false,
  timeout: 30_000
}, async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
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
    assert.equal(trigger.rows[0].tgenabled, 'O', 'role guard must be enabled for ordinary sessions');
    assert.match(trigger.rows[0].definition, /pg_has_role\(session_user, 'vow_app_runtime', 'MEMBER'\)/);
    assert.match(trigger.rows[0].definition, /TG_OP = 'INSERT'/);
    assert.match(trigger.rows[0].definition, /NEW\.role IS DISTINCT FROM 'member'/);
    assert.match(trigger.rows[0].definition, /TG_OP = 'UPDATE'/);
    assert.match(trigger.rows[0].definition, /42501/);
  } finally {
    await client.end();
  }
});
