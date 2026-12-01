import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const { Client } = pg;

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
  const l3Worker = compose.split('  identity-l3-worker:\\n')[1]?.split('\\n  identity-l3-purge-worker:')[0] || '';
  const api = compose.split('  api:\\n')[1]?.split('\\n  web:')[0] || '';
  assert.match(l3Worker, /IDENTITY_L3_ENCRYPTION_KEYRING/);
  assert.match(l3Worker, /IDENTITY_L3_ACTIVE_KEY_ID/);
  assert.match(api, /IDENTITY_L3_ENCRYPTION_KEYRING/);
  assert.match(api, /IDENTITY_L3_ACTIVE_KEY_ID/);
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
  assert.match(provision, /NOT EXISTS/);
  assert.match(provision, /FROM pg_class/);
  assert.doesNotMatch(provision, /POSTGRES_PASSWORD|VOW_RUNTIME_DATABASE_URL/);
});


test('migrated runtime role is DML-only and receives default privileges', {
  skip: !process.env.DATABASE_URL ? 'DATABASE_URL is not configured' : false,
  timeout: 30_000
}, async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const role = await client.query(
      `SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication,
              rolbypassrls, rolinherit,
              has_schema_privilege('vow_app_runtime', 'public', 'CREATE') AS schema_create
         FROM pg_roles WHERE rolname = 'vow_app_runtime'`
    );
    assert.equal(role.rowCount, 1, 'migration must create the runtime group');
    assert.deepEqual(role.rows[0], {
      rolcanlogin: false, rolsuper: false, rolcreatedb: false, rolcreaterole: false,
      rolreplication: false, rolbypassrls: false, rolinherit: false, schema_create: false
    });
    const tablePrivileges = await client.query(
      `SELECT count(*) FILTER (WHERE NOT has_table_privilege('vow_app_runtime', c.oid, 'SELECT')
                                OR NOT has_table_privilege('vow_app_runtime', c.oid, 'INSERT')
                                OR NOT has_table_privilege('vow_app_runtime', c.oid, 'UPDATE')
                                OR NOT has_table_privilege('vow_app_runtime', c.oid, 'DELETE')) AS missing_dml,
              count(*) FILTER (WHERE has_table_privilege('vow_app_runtime', c.oid, 'TRUNCATE')) AS truncate_grants
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','f')`
    );
    assert.equal(Number(tablePrivileges.rows[0].missing_dml), 0);
    assert.equal(Number(tablePrivileges.rows[0].truncate_grants), 0);
    const sequencePrivileges = await client.query(
      `SELECT count(*) FILTER (WHERE NOT has_sequence_privilege('vow_app_runtime', c.oid, 'USAGE')
                                OR NOT has_sequence_privilege('vow_app_runtime', c.oid, 'SELECT')) AS missing_sequence_grants
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'S'`
    );
    assert.equal(Number(sequencePrivileges.rows[0].missing_sequence_grants), 0);
    const defaults = await client.query(
      `SELECT EXISTS (
         SELECT 1 FROM pg_default_acl d
         JOIN pg_roles owner_role ON owner_role.oid = d.defaclrole
         CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
         WHERE d.defaclnamespace = 'public'::regnamespace
           AND d.defaclobjtype = 'r'
           AND owner_role.rolname = current_user
           AND acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime')
           AND acl.privilege_type = 'INSERT'
       ) AS table_default_grant,
       EXISTS (
         SELECT 1 FROM pg_default_acl d
         JOIN pg_roles owner_role ON owner_role.oid = d.defaclrole
         CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
         WHERE d.defaclnamespace = 'public'::regnamespace
           AND d.defaclobjtype = 'S'
           AND owner_role.rolname = current_user
           AND acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime')
           AND acl.privilege_type = 'USAGE'
       ) AS sequence_default_grant`
    );
    assert.equal(defaults.rows[0].table_default_grant, true);
    assert.equal(defaults.rows[0].sequence_default_grant, true);
  } finally {
    await client.end();
  }
});
