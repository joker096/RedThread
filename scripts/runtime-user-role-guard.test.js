import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);

test('runtime database identity cannot promote or demote user accounts through direct SQL', async () => {
  const migration = await readFile(
    new URL('server/migrations/289_block_runtime_user_role_mutation.sql', root),
    'utf8'
  );
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.prevent_runtime_user_role_change\(\)/);
  assert.match(migration, /NEW\.role IS DISTINCT FROM OLD\.role/);
  assert.match(migration, /pg_has_role\(session_user, 'vow_app_runtime', 'MEMBER'\)/);
  assert.match(migration, /RAISE EXCEPTION 'application runtime cannot change account roles'/);
  assert.match(migration, /ERRCODE = '42501'/);
  assert.match(migration, /BEFORE UPDATE OF role ON public\.users/);
  assert.match(migration, /EXECUTE FUNCTION public\.prevent_runtime_user_role_change\(\)/);
  assert.doesNotMatch(migration, /SECURITY DEFINER/i);
});
