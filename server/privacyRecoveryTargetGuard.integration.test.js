import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { assertPrivacyRecoveryReplayTarget, assertPrivacyRecoveryRestoreTarget } from './privacyRecoveryTargetGuard.js';

const adminUrl = process.env.DATABASE_URL;

function quoteIdentifier(value) {
  return '"' + value.replaceAll('"', '""') + '"';
}

function quoteLiteral(value) {
  return "'" + value.replaceAll("'", "''") + "'";
}

function roleUrl(databaseUrl, databaseName, roleName, password) {
  const url = new URL(databaseUrl);
  url.pathname = '/' + databaseName;
  url.username = roleName;
  url.password = password;
  return url.toString();
}

test('PostgreSQL 16 verifier rejects TEMP grants and pre-existing temporary schemas', {
  skip: !adminUrl ? 'DATABASE_URL is not configured' : false,
  timeout: 60_000
}, async () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
  const databaseName = 'vow_restore_temp_' + suffix;
  const roleName = 'vow_restore_temp_' + suffix;
  const password = randomUUID() + 'Aa1!';
  const databaseIdent = quoteIdentifier(databaseName);
  const roleIdent = quoteIdentifier(roleName);
  const admin = new Client({ connectionString: adminUrl });
  let adminConnected = false;
  let databaseCreated = false;
  let roleCreated = false;
  let verifier;
  let adminTarget;

  const env = {
    NODE_ENV: 'test',
    PRIVACY_RECOVERY_RESTORE_ISOLATED: 'true',
    PRIVACY_RECOVERY_RESTORE_DATABASE_NAME: databaseName,
    PRIVACY_RECOVERY_RESTORE_DATABASE_ROLE: roleName,
    PRIVACY_RECOVERY_RESTORE_CONFIRMATION: 'ISOLATED_RESTORE_ONLY'
  };

  try {
    await admin.connect();
    adminConnected = true;
    await admin.query('CREATE DATABASE ' + databaseIdent);
    databaseCreated = true;
    await admin.query('CREATE ROLE ' + roleIdent + ' LOGIN PASSWORD ' + quoteLiteral(password));
    roleCreated = true;
    await admin.query('REVOKE TEMPORARY ON DATABASE ' + databaseIdent + ' FROM PUBLIC');
    await admin.query('GRANT CONNECT ON DATABASE ' + databaseIdent + ' TO ' + roleIdent);

    const targetAdminUrl = new URL(adminUrl);
    targetAdminUrl.pathname = '/' + databaseName;
    adminTarget = new Client({ connectionString: targetAdminUrl.toString() });
    await adminTarget.connect();

    verifier = new Client({
      connectionString: roleUrl(adminUrl, databaseName, roleName, password)
    });
    await verifier.connect();

    const accepted = await assertPrivacyRecoveryRestoreTarget(verifier, env);
    assert.deepEqual(accepted, {
      databaseName,
      databaseRole: roleName,
      readOnlyRole: true
    });

    const sequenceName = 'restore_guard_sequence_' + suffix;
    const sequenceIdent = quoteIdentifier(sequenceName);
    await adminTarget.query('CREATE SEQUENCE public.' + sequenceIdent);
    await adminTarget.query('GRANT USAGE ON SEQUENCE public.' + sequenceIdent + ' TO ' + roleIdent);
    await assert.rejects(
      assertPrivacyRecoveryRestoreTarget(verifier, env),
      /privacy_recovery_restore_database_role_not_read_only/
    );
    await adminTarget.query('REVOKE USAGE ON SEQUENCE public.' + sequenceIdent + ' FROM ' + roleIdent);
    await assert.doesNotReject(assertPrivacyRecoveryRestoreTarget(verifier, env));

    const definerFunction = 'restore_guard_definer_' + suffix;
    const definerFunctionIdent = quoteIdentifier(definerFunction);
    await adminTarget.query(
      'CREATE FUNCTION public.' + definerFunctionIdent +
      '() RETURNS integer LANGUAGE sql SECURITY DEFINER AS ' + quoteLiteral('SELECT 1')
    );
    await adminTarget.query(
      'GRANT EXECUTE ON FUNCTION public.' + definerFunctionIdent + '() TO PUBLIC'
    );
    await assert.rejects(
      assertPrivacyRecoveryRestoreTarget(verifier, env),
      /privacy_recovery_restore_database_role_not_read_only/
    );
    await adminTarget.query(
      'REVOKE EXECUTE ON FUNCTION public.' + definerFunctionIdent + '() FROM PUBLIC'
    );
    await assert.doesNotReject(assertPrivacyRecoveryRestoreTarget(verifier, env));

    await admin.query('GRANT TEMPORARY ON DATABASE ' + databaseIdent + ' TO ' + roleIdent);
    await assert.rejects(
      assertPrivacyRecoveryRestoreTarget(verifier, env),
      /privacy_recovery_restore_database_role_not_read_only/
    );

    await verifier.query('CREATE TEMP TABLE verifier_shadow_fixture (id integer)');
    await admin.query('REVOKE TEMPORARY ON DATABASE ' + databaseIdent + ' FROM ' + roleIdent);
    await assert.rejects(
      assertPrivacyRecoveryRestoreTarget(verifier, env),
      /privacy_recovery_restore_database_role_not_read_only/
    );
  } finally {
    if (verifier) await verifier.end().catch(() => {});
    if (adminTarget) await adminTarget.end().catch(() => {});
    if (adminConnected) {
      if (databaseCreated) {
        await admin.query('REVOKE CONNECT ON DATABASE ' + databaseIdent + ' FROM PUBLIC').catch(() => {});
        await admin.query('DROP DATABASE IF EXISTS ' + databaseIdent + ' WITH (FORCE)').catch(() => {});
      }
      if (roleCreated) await admin.query('DROP ROLE IF EXISTS ' + roleIdent).catch(() => {});
      await admin.end().catch(() => {});
    }
  }
});


test('PostgreSQL replay role is confined to allowlisted DML and has no assumable memberships', {
  skip: !adminUrl ? 'DATABASE_URL is not configured' : false,
  timeout: 60_000
}, async () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
  const databaseName = 'vow_restore_replay_' + suffix;
  const roleName = 'vow_restore_replay_' + suffix;
  const granteeRoleName = 'vow_restore_grantee_' + suffix;
  const parentRoleName = 'vow_restore_parent_' + suffix;
  const password = randomUUID() + 'Aa1!';
  const databaseIdent = quoteIdentifier(databaseName);
  const roleIdent = quoteIdentifier(roleName);
  const granteeRoleIdent = quoteIdentifier(granteeRoleName);
  const parentRoleIdent = quoteIdentifier(parentRoleName);
  const admin = new Client({ connectionString: adminUrl });
  let adminConnected = false;
  let databaseCreated = false;
  let roleCreated = false;
  let granteeRoleCreated = false;
  let parentRoleCreated = false;
  let adminTarget;
  let replay;

  const env = {
    NODE_ENV: 'test',
    PRIVACY_RECOVERY_RESTORE_ISOLATED: 'true',
    PRIVACY_RECOVERY_RESTORE_DATABASE_NAME: databaseName,
    PRIVACY_RECOVERY_RESTORE_DATABASE_ROLE: roleName,
    PRIVACY_RECOVERY_RESTORE_CONFIRMATION: 'ISOLATED_RESTORE_ONLY'
  };

  try {
    await admin.connect();
    adminConnected = true;
    await admin.query('CREATE DATABASE ' + databaseIdent);
    databaseCreated = true;
    await admin.query('CREATE ROLE ' + roleIdent + ' LOGIN PASSWORD ' + quoteLiteral(password) +
      ' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS');
    roleCreated = true;
    await admin.query('REVOKE TEMPORARY ON DATABASE ' + databaseIdent + ' FROM PUBLIC');
    await admin.query('GRANT CONNECT ON DATABASE ' + databaseIdent + ' TO ' + roleIdent);

    const targetAdminUrl = new URL(adminUrl);
    targetAdminUrl.pathname = '/' + databaseName;
    adminTarget = new Client({ connectionString: targetAdminUrl.toString() });
    await adminTarget.connect();
    await adminTarget.query('GRANT USAGE ON SCHEMA public TO ' + roleIdent);
    await adminTarget.query('CREATE TABLE public.privacy_recovery_replay_receipts (id integer PRIMARY KEY)');
    await adminTarget.query('CREATE TABLE public.outside_replay_allowlist (id integer PRIMARY KEY)');
    await adminTarget.query('CREATE SEQUENCE public.gift_delivery_order_events_id_seq');
    await adminTarget.query('GRANT INSERT ON TABLE public.privacy_recovery_replay_receipts TO ' + roleIdent);
    await adminTarget.query('GRANT USAGE ON SEQUENCE public.gift_delivery_order_events_id_seq TO ' + roleIdent);
    await adminTarget.query('CREATE SEQUENCE public.outside_replay_sequence');


    replay = new Client({
      connectionString: roleUrl(adminUrl, databaseName, roleName, password)
    });
    await replay.connect();

    assert.deepEqual(await assertPrivacyRecoveryReplayTarget(replay, env), {
      databaseName,
      databaseRole: roleName,
      replayRole: true,
      writeScope: 'allowlisted'
    });
    await replay.query('INSERT INTO public.privacy_recovery_replay_receipts (id) VALUES (1)');
    await adminTarget.query('GRANT USAGE ON SEQUENCE public.outside_replay_sequence TO ' + roleIdent);
    await assert.rejects(
      assertPrivacyRecoveryReplayTarget(replay, env),
      /privacy_recovery_replay_database_role_privileges_invalid/
    );
    await adminTarget.query('REVOKE USAGE ON SEQUENCE public.outside_replay_sequence FROM ' + roleIdent);

    await adminTarget.query('GRANT UPDATE ON SEQUENCE public.gift_delivery_order_events_id_seq TO ' + roleIdent);
    await assert.rejects(
      assertPrivacyRecoveryReplayTarget(replay, env),
      /privacy_recovery_replay_database_role_privileges_invalid/
    );
    await adminTarget.query('REVOKE UPDATE ON SEQUENCE public.gift_delivery_order_events_id_seq FROM ' + roleIdent);

    await adminTarget.query('GRANT SELECT ON SEQUENCE public.gift_delivery_order_events_id_seq TO ' + roleIdent);
    await assert.rejects(
      assertPrivacyRecoveryReplayTarget(replay, env),
      /privacy_recovery_replay_database_role_privileges_invalid/
    );
    await adminTarget.query('REVOKE SELECT ON SEQUENCE public.gift_delivery_order_events_id_seq FROM ' + roleIdent);


    await adminTarget.query('GRANT INSERT ON TABLE public.outside_replay_allowlist TO ' + roleIdent);
    await assert.rejects(
      assertPrivacyRecoveryReplayTarget(replay, env),
      /privacy_recovery_replay_database_role_privileges_invalid/
    );
    await adminTarget.query('REVOKE INSERT ON TABLE public.outside_replay_allowlist FROM ' + roleIdent);

    await adminTarget.query('GRANT TRUNCATE ON TABLE public.privacy_recovery_replay_receipts TO ' + roleIdent);
    await assert.rejects(
      assertPrivacyRecoveryReplayTarget(replay, env),
      /privacy_recovery_replay_database_role_privileges_invalid/
    );
    await adminTarget.query('REVOKE TRUNCATE ON TABLE public.privacy_recovery_replay_receipts FROM ' + roleIdent);

    const definerFunction = 'replay_guard_definer_' + suffix;
    const definerFunctionIdent = quoteIdentifier(definerFunction);
    await adminTarget.query(
      'CREATE FUNCTION public.' + definerFunctionIdent +
      '() RETURNS integer LANGUAGE sql SECURITY DEFINER AS ' + quoteLiteral('SELECT 1')
    );
    await assert.rejects(
      assertPrivacyRecoveryReplayTarget(replay, env),
      /privacy_recovery_replay_database_role_privileges_invalid/
    );
    await adminTarget.query(
      'REVOKE EXECUTE ON FUNCTION public.' + definerFunctionIdent + '() FROM PUBLIC'
    );
    await assert.doesNotReject(assertPrivacyRecoveryReplayTarget(replay, env));

    await admin.query('CREATE ROLE ' + granteeRoleIdent + ' NOLOGIN');
    granteeRoleCreated = true;
    await admin.query('GRANT ' + roleIdent + ' TO ' + granteeRoleIdent);
    await assert.rejects(
      assertPrivacyRecoveryReplayTarget(replay, env),
      /privacy_recovery_replay_database_role_privileges_invalid/
    );
    await admin.query('REVOKE ' + roleIdent + ' FROM ' + granteeRoleIdent);

    await admin.query('CREATE ROLE ' + parentRoleIdent + ' NOLOGIN');
    parentRoleCreated = true;
    await admin.query('GRANT ' + parentRoleIdent + ' TO ' + roleIdent);
    await assert.rejects(
      assertPrivacyRecoveryReplayTarget(replay, env),
      /privacy_recovery_replay_database_role_privileges_invalid/
    );
    await admin.query('REVOKE ' + parentRoleIdent + ' FROM ' + roleIdent);
    await assert.doesNotReject(assertPrivacyRecoveryReplayTarget(replay, env));
  } finally {
    if (replay) await replay.end().catch(() => {});
    if (adminTarget) await adminTarget.end().catch(() => {});
    if (adminConnected) {
      if (databaseCreated) {
        await admin.query('REVOKE CONNECT ON DATABASE ' + databaseIdent + ' FROM PUBLIC').catch(() => {});
        await admin.query('DROP DATABASE IF EXISTS ' + databaseIdent + ' WITH (FORCE)').catch(() => {});
      }
      if (granteeRoleCreated) await admin.query('DROP ROLE IF EXISTS ' + granteeRoleIdent).catch(() => {});
      if (parentRoleCreated) await admin.query('DROP ROLE IF EXISTS ' + parentRoleIdent).catch(() => {});
      if (roleCreated) await admin.query('DROP ROLE IF EXISTS ' + roleIdent).catch(() => {});
      await admin.end().catch(() => {});
    }
  }
});
