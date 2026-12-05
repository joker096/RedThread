import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const { Client } = pg;

const root = new URL('../', import.meta.url);

test('PR workflow concurrency cancels obsolete SHA runs without coupling separate PRs', async () => {
  const workflows = [
    ['.github/workflows/ci.yml', 'ci-'],
    ['.github/workflows/browser-e2e.yml', 'browser-e2e-'],
    ['.github/workflows/mobile-build.yml', 'mobile-build-'],
    ['.github/workflows/mobile-device-smoke.yml', 'virtual-device-smoke-']
  ];
  for (const [path, prefix] of workflows) {
    const source = await readFile(new URL(path, root), 'utf8');
    const concurrency = source.split('concurrency:\n')[1]?.split('\njobs:')[0] || '';
    assert.ok(concurrency.includes(`group: ${prefix}`), path + ' must define its own concurrency group');
    assert.ok(concurrency.includes('github.event.pull_request.number || github.ref'),
      path + ' must serialize runs by PR so a newer HEAD cancels obsolete queued/running checks');
    assert.ok(concurrency.includes('cancel-in-progress: true'));
    assert.ok(!concurrency.includes('pull_request.head.sha'));
  }
});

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
  const diditWorker = databaseServices.find(service => service.name === 'didit-erasure');
  assert.ok(diditWorker, 'Didit erasure must have an isolated worker service');
  assert.match(diditWorker.databaseUrl, /VOW_DIDIT_ERASURE_DATABASE_URL/,
    'Didit erasure must use its dedicated least-privilege login');
  assert.doesNotMatch(diditWorker.databaseUrl, /POSTGRES_USER|VOW_RUNTIME_DATABASE_URL/);
  const runtime = databaseServices.filter(service =>
    service.name !== 'migrate' && service.name !== 'didit-erasure'
  );
  assert.ok(runtime.length >= 10, 'all API and background services must declare a database URL');
  for (const service of runtime) {
    assert.match(service.databaseUrl, /VOW_RUNTIME_DATABASE_URL/, service.name + ' must use the DML-only runtime login');
    assert.doesNotMatch(service.databaseUrl, /POSTGRES_USER/, service.name + ' must not inherit the migration owner');
  }
  const l3Worker = compose.split('  identity-l3-worker:')[1]?.split('  identity-l3-purge-worker:')[0] || '';
  const api = compose.split('  api:')[1]?.split('  web:')[0] || '';
  assert.match(l3Worker, /IDENTITY_L3_ENCRYPTION_KEYRING/);
  assert.match(l3Worker, /IDENTITY_L3_ACTIVE_KEY_ID/);
  assert.match(api, /IDENTITY_L3_ENCRYPTION_KEYRING/);
  assert.match(api, /IDENTITY_L3_ACTIVE_KEY_ID/);
});

test('Didit erasure worker provisions a dedicated non-owner database login', async () => {
  const provision = await readFile(new URL('scripts/provision-didit-erasure-worker-login.sql', root), 'utf8');
  const migration = await readFile(new URL('server/migrations/286_didit_erasure_worker_role_boundary.sql', root), 'utf8');
  assert.ok(provision.includes('\\password vow_didit_erasure_worker_login'));
  assert.ok(provision.includes('GRANT vow_didit_erasure_worker TO vow_didit_erasure_worker_login\n  WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;'));
  assert.match(provision, /NOT has_database_privilege\('vow_didit_erasure_worker_login',[\s\S]*'CREATE'/);
  assert.match(provision, /has_function_privilege\('vow_didit_erasure_worker_login'/);
  assert.match(migration, /CREATE ROLE vow_didit_erasure_worker NOLOGIN NOINHERIT/);
  assert.ok(migration.includes('REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER, UPDATE ON public.identity_verification_erasure_jobs FROM vow_app_runtime'));
  assert.match(migration, /GRANT SELECT, UPDATE ON public\.identity_verification_erasure_jobs TO vow_didit_erasure_worker/);
  assert.match(migration, /GRANT SELECT, INSERT, UPDATE ON public\.identity_verification_erasure_session_receipts TO vow_didit_erasure_worker/);
});

test('ambiguous Didit create reservations require audited operator reconciliation', async () => {
  const migration = await readFile(new URL('server/migrations/287_fail_closed_ambiguous_didit_session_reservations.sql', root), 'utf8');
  const confirmationMigration = await readFile(new URL('server/migrations/288_grant_didit_reservation_confirmation.sql', root), 'utf8');
  const operatorProvision = await readFile(new URL('scripts/provision-privacy-recovery-operator.sql', root), 'utf8');
  const requeueMigration = await readFile(new URL('server/migrations/285_didit_erasure_operator_requeue.sql', root), 'utf8');
  assert.ok(migration.includes("status IN ('reserved', 'created', 'rejected', 'reconciled')"));
  assert.ok(migration.includes('didit_session_creation_reservation_ambiguous'));
  assert.ok(migration.includes('reconcile_didit_session_creation_reservations'));
  assert.ok(migration.includes("target_type = 'didit_reservation'"));
  assert.ok(migration.includes("status = 'reserved'"));
  assert.ok(migration.includes("created_at <= statement_timestamp() - INTERVAL '60 seconds'"));
  assert.ok(migration.includes('REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER, UPDATE'));
  assert.ok(migration.includes('identity_verification_session_reservations FROM vow_app_runtime'));
  assert.ok(migration.includes('vow_app_runtime_login is not provisioned yet'));
  assert.ok(migration.includes("has_column_privilege(login_oid, 'public.identity_verification_session_reservations', 'status', 'UPDATE')"));
  assert.ok(confirmationMigration.includes('GRANT UPDATE (provider_confirmed_at)'));
  assert.ok(confirmationMigration.includes("'provider_confirmed_at', 'UPDATE'"));
  assert.ok(confirmationMigration.includes('NEW.provider_confirmed_at < OLD.created_at'));
  assert.ok(confirmationMigration.includes('NEW.provider_confirmed_at > statement_timestamp()'));
  assert.ok(operatorProvision.includes('identity_verification_session_reservations'));
  assert.ok(operatorProvision.includes('reconcile_didit_session_creation_reservations'));
  assert.ok(operatorProvision.includes('requeue_identity_verification_erasure_job'));
  assert.ok(requeueMigration.includes("'vow-account-erasure:' || OLD.vendor_data::text || ':g'"));
  assert.ok(requeueMigration.includes('sessions_deleted=0'));
  const runtimeLoginProvision = await readFile(new URL('scripts/provision-runtime-database-login.sql', root), 'utf8');
  assert.ok(runtimeLoginProvision.includes("has_table_privilege('vow_app_runtime_login',"));
  assert.ok(runtimeLoginProvision.includes("'public.identity_verification_session_reservations', 'DELETE'"));
  assert.ok(runtimeLoginProvision.includes("'public.identity_verification_erasure_jobs', 'DELETE'"));
  assert.ok(runtimeLoginProvision.includes("'public.didit_erasure_reservation_gate', 'SELECT'"));
  assert.ok(runtimeLoginProvision.includes("'public.didit_erasure_created_session_locators', 'SELECT'"));
  assert.ok(runtimeLoginProvision.includes("'public.identity_verification_session_reservations', 'user_id', 'UPDATE'"));
  assert.ok(runtimeLoginProvision.includes("'public.identity_verification_session_reservations', 'id', 'UPDATE'"));
  assert.ok(runtimeLoginProvision.includes("'public.identity_verification_session_reservations', 'created_at', 'UPDATE'"));
  assert.ok(runtimeLoginProvision.includes("'public.identity_verification_session_reservations', 'provider_confirmed_at', 'UPDATE'"));
});

test('API startup validates L3 storage with the versioned keyring, not only the legacy key', async () => {
  const api = await readFile(new URL('server/index.js', root), 'utf8');
  const startup = api.split("if (process.env.IDENTITY_L3_ENABLED === 'true') {")[1]?.split('} else if')[0] || '';
  assert.match(startup, /key: parseIdentityL3EncryptionKeyring\(\)/);
  assert.doesNotMatch(startup, /key: process\.env\.IDENTITY_L3_ENCRYPTION_KEY/);
});

test('runtime database role migration grants DML but not ownership, DDL or truncation', async () => {
  const migration = await readFile(new URL('server/migrations/271_create_runtime_database_role.sql', root), 'utf8');
  const boundary = await readFile(new URL('server/migrations/272_validate_runtime_database_role_boundary.sql', root), 'utf8');
  const loginBoundary = await readFile(new URL('server/migrations/273_validate_runtime_login_effective_boundary.sql', root), 'utf8');
  const sequenceBoundary = await readFile(new URL('server/migrations/276_validate_runtime_sequence_login_boundary.sql', root), 'utf8');
  const auditBoundary = await readFile(new URL('server/migrations/275_restrict_operator_requeue_audit_runtime_access.sql', root), 'utf8');
  const l3RuntimeFunctions = await readFile(new URL('server/migrations/279_grant_runtime_identity_l3_read_functions.sql', root), 'utf8');
  assert.match(migration, /CREATE ROLE vow_app_runtime NOLOGIN NOINHERIT/);
  assert.match(migration, /GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES/);
  assert.match(migration, /GRANT USAGE, SELECT ON ALL SEQUENCES/);
  assert.match(migration, /ALTER DEFAULT PRIVILEGES/);
  assert.match(migration, /REVOKE CREATE ON SCHEMA public FROM PUBLIC/);
  assert.doesNotMatch(migration, /GRANT ALL PRIVILEGES|GRANT TRUNCATE|ALTER .* OWNER TO vow_app_runtime/i);
  assert.match(boundary, /pg_auth_members[\s\S]*unexpected role membership/);
  assert.match(boundary, /pg_largeobject_metadata[\s\S]*must not own database objects/);
  assert.match(boundary, /has_database_privilege[\s\S]*'TEMP'[\s\S]*unexpected database CREATE or TEMP privilege/);
  assert.match(boundary, /has_table_privilege[\s\S]*non-DML table privileges/);
  assert.match(boundary, /aclexplode\(COALESCE\(c\.relacl, acldefault\('S', c\.relowner\)\)\)[\s\S]*sequence UPDATE privilege/);
  assert.match(boundary, /unexpected direct function EXECUTE grants/);
  assert.match(boundary, /to_regprocedure\('public\.identity_l3_current_decision\(uuid\)'\)[\s\S]*to_regprocedure\('public\.identity_l3_has_active_approval\(uuid\)'\)/);
  assert.match(boundary, /REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA %I FROM PUBLIC/);
  assert.match(boundary, /n\.nspname <> 'information_schema'[\s\S]*n\.nspname NOT LIKE 'pg_%'[\s\S]*has_function_privilege\(runtime_oid/);
  assert.match(boundary, /pg_default_acl[\s\S]*acl\.grantee = 0::oid[\s\S]*schema-specific default function EXECUTE grants/);
  assert.match(boundary, /ALTER DEFAULT PRIVILEGES/);
  assert.match(boundary, /REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC/);
  assert.match(boundary, /effective function EXECUTE privilege/);
  assert.match(boundary, /has_function_privilege[\s\S]*can execute SECURITY DEFINER functions/);
  assert.match(auditBoundary, /REVOKE ALL PRIVILEGES ON TABLE public\.privacy_recovery_operator_requeue_audit[\s\S]*FROM PUBLIC, vow_app_runtime/);
  assert.match(auditBoundary, /vow_app_runtime_login/);
  assert.match(auditBoundary, /has_any_column_privilege/);
  assert.match(loginBoundary, /vow_app_runtime_login/);
  assert.match(loginBoundary, /unexpected role membership/);
  assert.match(loginBoundary, /is granted to another role/);
  assert.match(loginBoundary, /pg_has_role\(login_oid, c\.relowner, 'MEMBER'\)/);
  assert.match(loginBoundary, /pg_largeobject_metadata[\s\S]*lom\.lomowner/);
  assert.match(loginBoundary, /has_database_privilege\(login_oid[\s\S]*'TEMP'/);
  assert.match(loginBoundary, /aclexplode\([\s\S]*acldefault\('S', c\.relowner\)[\s\S]*sequence UPDATE privilege/);
  assert.match(loginBoundary, /pg_default_acl[\s\S]*defaclobjtype = 'S'[\s\S]*sequence UPDATE privilege/);
  assert.doesNotMatch(loginBoundary, /has_sequence_privilege/);
  assert.match(sequenceBoundary, /aclexplode\([\s\S]*acldefault\('S', c\.relowner\)[\s\S]*sequence UPDATE privilege/);
  assert.match(sequenceBoundary, /pg_default_acl[\s\S]*defaclobjtype = 'S'[\s\S]*future sequence UPDATE default privilege/);
  assert.doesNotMatch(sequenceBoundary, /has_sequence_privilege/);
  assert.match(loginBoundary, /to_regprocedure\('public\.identity_l3_current_decision\(uuid\)'\)[\s\S]*to_regprocedure\('public\.identity_l3_has_active_approval\(uuid\)'\)/);
  assert.match(loginBoundary, /has_function_privilege\(login_oid[\s\S]*'EXECUTE'/);
  assert.match(l3RuntimeFunctions, /GRANT EXECUTE ON FUNCTION public\.identity_l3_current_decision\(UUID\) TO vow_app_runtime/);
  assert.match(l3RuntimeFunctions, /GRANT EXECUTE ON FUNCTION public\.identity_l3_has_active_approval\(UUID\) TO vow_app_runtime/);
  assert.match(l3RuntimeFunctions, /runtime_identity_l3_read_function_must_not_be_security_definer/);
  assert.match(l3RuntimeFunctions, /runtime_has_unreviewed_application_function_execute/);
});

test('runtime login provisioning uses an interactive password prompt and grants CONNECT to its own database', async () => {
  const provision = await readFile(new URL('scripts/provision-runtime-database-login.sql', root), 'utf8');
  assert.match(provision, /\\password vow_app_runtime_login/);
  assert.ok(provision.includes("SELECT format('GRANT CONNECT ON DATABASE %I TO vow_app_runtime_login', current_database())"));
  assert.ok(provision.includes("\\gexec"), 'the generated GRANT must be executed by psql');
  assert.match(provision, /BEGIN;[\s\S]*COMMIT;/, 'role creation and grants must be atomic');
  assert.ok(provision.includes("pg_auth_members WHERE roleid = (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime_login')"), 'no other role may inherit the runtime login');
  assert.ok(!provision.includes(':"DBNAME"'), 'provisioning must not depend on an unset psql variable');
  assert.match(provision, /GRANT vow_app_runtime TO vow_app_runtime_login WITH ADMIN FALSE, INHERIT TRUE, SET FALSE/);
  assert.match(provision, /NOT EXISTS/);
  assert.match(provision, /FROM pg_class/);
  assert.match(provision, /FROM pg_largeobject_metadata[\s\S]*lom\.lomowner/);
  assert.match(provision, /FROM pg_namespace[\s\S]*n\.nspowner/);
  assert.match(provision, /FROM pg_proc[\s\S]*p\.proowner/);
  assert.match(provision, /FROM pg_type[\s\S]*t\.typowner/);
  assert.match(provision, /FROM pg_database[\s\S]*d\.datdba/);
  assert.match(provision, /has_database_privilege[\s\S]*'TEMP'/);
  assert.match(provision, /has_schema_privilege[\s\S]*'CREATE'/);
  assert.match(provision, /has_table_privilege[\s\S]*'TRUNCATE'/);
  assert.match(provision, /aclexplode\(COALESCE\(c\.relacl, acldefault\('S', c\.relowner\)\)\)[\s\S]*acl\.privilege_type = 'UPDATE'/);
  assert.match(provision, /pg_default_acl[\s\S]*defaclobjtype = 'S'[\s\S]*acl\.privilege_type = 'UPDATE'/);
  assert.doesNotMatch(provision, /has_sequence_privilege/);
  assert.match(provision, /to_regprocedure\('public\.identity_l3_current_decision\(uuid\)'\)[\s\S]*to_regprocedure\('public\.identity_l3_has_active_approval\(uuid\)'\)/);
  assert.match(provision, /has_function_privilege\('vow_app_runtime_login'[\s\S]*'EXECUTE'/);
  assert.match(provision, /pg_default_acl[\s\S]*acl\.grantee = 0::oid[\s\S]*'EXECUTE'/);
  assert.doesNotMatch(provision, /POSTGRES_PASSWORD|VOW_RUNTIME_DATABASE_URL/);

  const runbook = await readFile(new URL('docs/OPERATIONS_BACKUPS.md', root), 'utf8');
  assert.ok(runbook.includes('PRIVACY_RECOVERY_WRITER_LOCK_FILE=/var/lib/vow-privacy-admission/writers.lock'),
    'operator examples must use the persistent writer-admission lock path');
  assert.ok(!runbook.includes('PRIVACY_RECOVERY_WRITER_LOCK_FILE=/run/vow-privacy/writers.lock'),
    'volatile /run lock paths can lose the maintenance marker after reboot');
});


test('privacy recovery operator login provisioning is atomic and database-local', async () => {
  const provision = await readFile(new URL('scripts/provision-privacy-recovery-operator.sql', root), 'utf8');
  assert.match(provision, /BEGIN;[\s\S]*CREATE ROLE[\s\S]*COMMIT;/,
    'operator login creation and grants must commit atomically');
  assert.ok(provision.includes("SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'operator_login')"),
    'CONNECT must target the database selected by the authenticated psql session');
  assert.ok(provision.includes('\\gexec'), 'the generated database-specific GRANT must be executed by psql');
  assert.ok(!provision.includes(':"DBNAME"'), 'operator provisioning must not depend on an unset DBNAME variable');
  assert.match(provision, /GRANT vow_privacy_recovery_operator TO :"operator_login"[\s\S]*WITH ADMIN FALSE, INHERIT FALSE, SET TRUE/);
  assert.match(provision, /NOT EXISTS[\s\S]*operator_login_boundary_valid/,
    'the script must verify the isolated operator membership before commit');
  assert.match(provision, /identity_verification_erasure_jobs[\s\S]*identity_verification_erasure_session_receipts[\s\S]*identity_verification_erasure_user_receipts/,
    'operator login must not own Didit erasure obligations or receipts');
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
    const membership = await client.query(
      `SELECT count(*) AS unexpected_memberships
         FROM pg_auth_members m
         JOIN pg_roles runtime_role ON runtime_role.oid = m.member
         JOIN pg_roles member_role ON member_role.oid = m.member
        WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime')
           OR (m.roleid = (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime')
               AND NOT (member_role.rolname = 'vow_app_runtime_login'
                        AND NOT m.admin_option AND m.inherit_option AND NOT m.set_option))`
    );
    assert.equal(Number(membership.rows[0].unexpected_memberships), 0);
    const ownership = await client.query(
      `SELECT
         (SELECT count(*) FROM pg_class WHERE relowner = (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime')) +
         (SELECT count(*) FROM pg_namespace WHERE nspowner = (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime')) +
         (SELECT count(*) FROM pg_proc WHERE proowner = (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime')) +
         (SELECT count(*) FROM pg_type WHERE typowner = (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime')) +
         (SELECT count(*) FROM pg_database WHERE datdba = (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime')) +
         (SELECT count(*) FROM pg_largeobject_metadata WHERE lomowner = (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime'))
         AS owned_objects`
    );
    assert.equal(Number(ownership.rows[0].owned_objects), 0);
    const databasePrivileges = await client.query(
      `SELECT has_database_privilege('vow_app_runtime', current_database(), 'CREATE') AS can_create_database_objects,
              has_database_privilege('vow_app_runtime', current_database(), 'TEMP') AS can_create_temp_objects`
    );
    assert.equal(databasePrivileges.rows[0].can_create_database_objects, false);
    assert.equal(databasePrivileges.rows[0].can_create_temp_objects, false);
    const executableApplicationFunctions = await client.query(
      `SELECT count(*) AS count
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_%'
          AND p.oid NOT IN (
            to_regprocedure('public.identity_l3_current_decision(uuid)'),
            to_regprocedure('public.identity_l3_has_active_approval(uuid)'),
            to_regprocedure('public.reopen_identity_verification_erasure_job_for_late_session(uuid)')
          )
          AND has_function_privilege('vow_app_runtime', p.oid, 'EXECUTE')`
    );
    assert.equal(Number(executableApplicationFunctions.rows[0].count), 0,
      'runtime must not execute unreviewed application-schema functions');
    const allowedL3ReadFunctions = await client.query(
      `SELECT count(*) AS count
         FROM pg_proc p
        WHERE p.oid IN (
          to_regprocedure('public.identity_l3_current_decision(uuid)'),
          to_regprocedure('public.identity_l3_has_active_approval(uuid)')
        )
          AND NOT p.prosecdef
          AND has_function_privilege('vow_app_runtime', p.oid, 'EXECUTE')`
    );
    assert.equal(Number(allowedL3ReadFunctions.rows[0].count), 2,
      'runtime must execute only the two reviewed SECURITY INVOKER L3 read functions');
    const executableDefinerFunctions = await client.query(
      `SELECT count(*) AS count
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_%'
          AND p.prosecdef
          AND p.oid <> to_regprocedure('public.reopen_identity_verification_erasure_job_for_late_session(uuid)')
          AND has_function_privilege('vow_app_runtime', p.oid, 'EXECUTE')`
    );
    assert.equal(Number(executableDefinerFunctions.rows[0].count), 0,
      'runtime must not execute SECURITY DEFINER functions in any user schema');
    const publicFunctionDefaults = await client.query(
      `SELECT count(*) AS count
         FROM pg_default_acl d
         CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
        WHERE d.defaclrole = (SELECT oid FROM pg_roles WHERE rolname = current_user)
          AND d.defaclobjtype = 'f' AND acl.grantee = 0::oid
          AND acl.privilege_type = 'EXECUTE'`
    );
    assert.equal(Number(publicFunctionDefaults.rows[0].count), 0,
      'migration owner must not default-grant function EXECUTE to PUBLIC');
    const tablePrivileges = await client.query(
      `SELECT count(*) FILTER (WHERE NOT has_table_privilege('vow_app_runtime', c.oid, 'SELECT')
                                OR NOT has_table_privilege('vow_app_runtime', c.oid, 'INSERT')
                                OR NOT has_table_privilege('vow_app_runtime', c.oid, 'UPDATE')
                                OR NOT has_table_privilege('vow_app_runtime', c.oid, 'DELETE')) AS missing_dml,
              count(*) FILTER (WHERE has_table_privilege('vow_app_runtime', c.oid, 'TRUNCATE')) AS truncate_grants
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','f')
          AND c.relname NOT IN ('privacy_recovery_operator_requeue_audit', 'paddle_fixed_term_entitlements', 'identity_verification_session_reservations', 'identity_verification_erasure_jobs', 'identity_verification_erasure_session_receipts', 'identity_verification_erasure_user_receipts', 'didit_erasure_reservation_gate', 'didit_erasure_created_session_locators', 'privacy_recovery_restore_imports')`
    );
    assert.equal(Number(tablePrivileges.rows[0].missing_dml), 0);
    assert.equal(Number(tablePrivileges.rows[0].truncate_grants), 0);
    const reservationPrivileges = await client.query(
      `SELECT
         has_table_privilege('vow_app_runtime', 'public.identity_verification_session_reservations', 'DELETE') AS can_delete,
         has_table_privilege('vow_app_runtime', 'public.identity_verification_session_reservations', 'TRUNCATE') AS can_truncate,
         has_column_privilege('vow_app_runtime', 'public.identity_verification_session_reservations', 'status', 'UPDATE') AS can_record_outcome,
         has_column_privilege('vow_app_runtime', 'public.identity_verification_session_reservations', 'provider_session_id', 'UPDATE') AS can_record_session,
         has_column_privilege('vow_app_runtime', 'public.identity_verification_session_reservations', 'resolved_at', 'UPDATE') AS can_record_resolution,
         has_column_privilege('vow_app_runtime', 'public.identity_verification_session_reservations', 'provider_confirmed_at', 'UPDATE') AS can_record_confirmation,
         has_column_privilege('vow_app_runtime', 'public.identity_verification_session_reservations', 'user_id', 'UPDATE') AS can_reassign_owner,
         has_column_privilege('vow_app_runtime', 'public.identity_verification_session_reservations', 'id', 'UPDATE') AS can_rewrite_id,
         has_column_privilege('vow_app_runtime', 'public.identity_verification_session_reservations', 'created_at', 'UPDATE') AS can_rewrite_created_at`
    );
    assert.deepEqual(reservationPrivileges.rows[0], {
      can_delete: false,
      can_truncate: false,
      can_record_outcome: true,
      can_record_session: true,
      can_record_resolution: true,
      can_record_confirmation: true,
      can_reassign_owner: false,
      can_rewrite_id: false,
      can_rewrite_created_at: false
    });
    const auditAccess = await client.query(
      `SELECT
         has_table_privilege('vow_app_runtime', 'public.privacy_recovery_operator_requeue_audit', 'SELECT') AS group_select,
         has_table_privilege('vow_app_runtime', 'public.privacy_recovery_operator_requeue_audit', 'INSERT') AS group_insert,
         has_table_privilege('vow_app_runtime', 'public.privacy_recovery_operator_requeue_audit', 'UPDATE') AS group_update,
         has_table_privilege('vow_app_runtime', 'public.privacy_recovery_operator_requeue_audit', 'DELETE') AS group_delete,
         CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vow_app_runtime_login')
            THEN has_table_privilege('vow_app_runtime_login', 'public.privacy_recovery_operator_requeue_audit', 'SELECT')
            ELSE false END AS login_select,
         CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vow_app_runtime_login')
            THEN has_table_privilege('vow_app_runtime_login', 'public.privacy_recovery_operator_requeue_audit', 'INSERT')
            ELSE false END AS login_insert,
         CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vow_app_runtime_login')
            THEN has_table_privilege('vow_app_runtime_login', 'public.privacy_recovery_operator_requeue_audit', 'UPDATE')
            ELSE false END AS login_update,
         CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vow_app_runtime_login')
            THEN has_table_privilege('vow_app_runtime_login', 'public.privacy_recovery_operator_requeue_audit', 'DELETE')
            ELSE false END AS login_delete`
    );
    assert.deepEqual(Object.values(auditAccess.rows[0]), Array(8).fill(false),
      'runtime group and login must not read or forge operator requeue audit rows');
    const sequencePrivileges = await client.query(
      `SELECT
         (SELECT count(*) * 2 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'S') AS expected_sequence_grants,
         (SELECT count(*) FROM pg_class c
           CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('S', c.relowner))) acl
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'S'
            AND acl.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime')
            AND acl.privilege_type IN ('USAGE', 'SELECT')) AS actual_sequence_grants,
         (SELECT count(*) FROM pg_class c
           CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('S', c.relowner))) acl
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'S'
            AND acl.grantee IN ((SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime'), 0::oid)
            AND acl.privilege_type = 'UPDATE') AS forbidden_sequence_update_grants`
    );
    assert.equal(Number(sequencePrivileges.rows[0].actual_sequence_grants),
      Number(sequencePrivileges.rows[0].expected_sequence_grants));
    assert.equal(Number(sequencePrivileges.rows[0].forbidden_sequence_update_grants), 0);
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


test('Didit erasure worker receives a dedicated non-owner database login and cannot touch unrelated data', async () => {
  const provision = await readFile(new URL('scripts/provision-didit-erasure-worker-login.sql', root), 'utf8');
  const migration = await readFile(new URL('server/migrations/286_didit_erasure_worker_role_boundary.sql', root), 'utf8');
  const compose = await readFile(new URL('compose.yaml', root), 'utf8');
  assert.match(provision, /CREATE ROLE vow_didit_erasure_worker_login LOGIN INHERIT NOSUPERUSER/);
  assert.ok(provision.includes('GRANT vow_didit_erasure_worker TO vow_didit_erasure_worker_login\n  WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;'));
  assert.match(provision, /has_table_privilege\('vow_didit_erasure_worker_login'[\s\S]*'DELETE'/);
  assert.match(provision, /has_function_privilege\('vow_didit_erasure_worker_login'[\s\S]*'EXECUTE'/);
  assert.ok(migration.includes('REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER, UPDATE ON public.identity_verification_erasure_jobs FROM vow_app_runtime'));
  assert.ok(migration.includes('REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER, UPDATE ON public.identity_verification_erasure_jobs FROM vow_app_runtime'));
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.reopen_identity_verification_erasure_job_for_late_session\(UUID\)[\s\S]*TO vow_app_runtime/);
  assert.doesNotMatch(migration, /GRANT UPDATE \([\s\S]*?\)\s+ON public\.identity_verification_erasure_jobs TO vow_app_runtime/);
  assert.match(migration, /GRANT SELECT, UPDATE ON public\.identity_verification_erasure_jobs TO vow_didit_erasure_worker/);
  assert.match(migration, /new Didit erasure obligations must begin in queued state/);
  assert.match(migration, /API runtime may only reopen a completed Didit erasure for a late session creation/);
  const diditServiceStart = compose.indexOf('  didit-erasure:');
  const diditServiceEnd = compose.indexOf(String.fromCharCode(10) + '  identity-l3-expiry:', diditServiceStart);
  const diditService = compose.slice(diditServiceStart, diditServiceEnd);
  assert.match(diditService, /VOW_DIDIT_ERASURE_DATABASE_URL/);
  assert.doesNotMatch(diditService, /VOW_RUNTIME_DATABASE_URL/);
});
