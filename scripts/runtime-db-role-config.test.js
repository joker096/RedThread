import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);

test('Compose keeps migration owner separate from every runtime database connection', async () => {
  const compose = await readFile(new URL('compose.yaml', root), 'utf8');
  const servicesText = compose.split('services:\n')[1]?.split('\nvolumes:\n')[0];
  assert.ok(servicesText, 'Compose services section must exist');
  const services = [];
  let current = null;
  for (const line of servicesText.split('\n')) {
    const match = line.match(/^  ([a-z0-9_-]+):$/);
    if (match) {
      if (current) services.push(current);
      current = { name: match[1], databaseUrl: null };
    } else if (current && /^DATABASE_URL:/.test(line.trimStart())) {
      current.databaseUrl = line.trim();
    }
  }
  if (current) services.push(current);
  const databaseServices = services.filter(service => service.databaseUrl);
  const migration = databaseServices.find(service => service.name === 'migrate');
  assert.ok(migration);
  assert.match(migration.databaseUrl, /POSTGRES_USER/);
  const runtime = databaseServices.filter(service => service.name !== 'migrate');
  assert.ok(runtime.length >= 10, 'all API and background services must declare a database URL');
  for (const service of runtime) {
    assert.match(service.databaseUrl, /VOW_RUNTIME_DATABASE_URL/, service.name + ' must use the DML-only runtime login');
    assert.doesNotMatch(service.databaseUrl, /POSTGRES_USER/, service.name + ' must not inherit the migration owner');
  }
});

test('runtime database role migration grants DML but not ownership, DDL or truncation', async () => {
  const migration = await readFile(new URL('server/migrations/271_create_runtime_database_role.sql', root), 'utf8');
  assert.match(migration, /CREATE ROLE vow_app_runtime NOLOGIN NOINHERIT/);
  assert.match(migration, /GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES/);
  assert.match(migration, /GRANT USAGE, SELECT ON ALL SEQUENCES/);
  assert.match(migration, /ALTER DEFAULT PRIVILEGES/);
  assert.match(migration, /REVOKE CREATE ON SCHEMA public FROM PUBLIC/);
  assert.doesNotMatch(migration, /GRANT ALL PRIVILEGES|GRANT TRUNCATE|ALTER .* OWNER TO vow_app_runtime/i);
});

test('runtime login provisioning uses an interactive password prompt and no application membership', async () => {
  const provision = await readFile(new URL('scripts/provision-runtime-database-login.sql', root), 'utf8');
  assert.match(provision, /\\password vow_app_runtime_login/);
  assert.match(provision, /GRANT vow_app_runtime TO vow_app_runtime_login WITH ADMIN FALSE, INHERIT TRUE, SET FALSE/);
  assert.match(provision, /NOT EXISTS\\s*\\(\\s*SELECT 1 FROM pg_class/);
  assert.doesNotMatch(provision, /POSTGRES_PASSWORD|VOW_RUNTIME_DATABASE_URL/);
});
