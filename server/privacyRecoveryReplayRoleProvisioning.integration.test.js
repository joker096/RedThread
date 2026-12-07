import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { assertPrivacyRecoveryReplayTarget } from './privacyRecoveryTargetGuard.js';
import { stagePrivacyRecoveryEvents } from './privacyRecoveryReplay.js';

const adminUrl = process.env.DATABASE_URL;
const psqlAvailable = spawnSync('psql', ['--version'], { encoding: 'utf8' }).status === 0;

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

test('replay grant script provisions only the reviewed PostgreSQL table and sequence scope', {
  skip: !adminUrl || !psqlAvailable ? 'DATABASE_URL or psql is not configured' : false,
  timeout: 60_000
}, async () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
  const databaseName = 'vow_restore_replay_' + suffix;
  const ownerRoleName = 'vow_restore_owner_' + suffix;
  const replayRoleName = 'vow_restore_replay_' + suffix;
  const replayPassword = randomUUID() + 'Aa1!';
  const databaseIdent = quoteIdentifier(databaseName);
  const ownerRoleIdent = quoteIdentifier(ownerRoleName);
  const replayRoleIdent = quoteIdentifier(replayRoleName);
  const scriptPath = fileURLToPath(new URL('../scripts/grant-privacy-recovery-replay-role.sql', import.meta.url));

  const admin = new Client({ connectionString: adminUrl });
  let adminConnected = false;
  let databaseCreated = false;
  let ownerRoleCreated = false;
  let replayRoleCreated = false;
  let adminRoleName;
  let adminTarget;
  let replay;

  const sequenceTables = new Set([
    'gift_delivery_order_events',
    'gift_address_draft_consent_events',
    'gift_address_vault_access_events',
    'ad_consent_history',
    'identity_l3_consent_events',
    'profile_voice_intro_consent_events',
    'private_photo_purge_queue',
    'private_voice_intro_purge_queue'
  ]);
  const tables = [
    'privacy_recovery_events',
    'privacy_recovery_restore_imports',
    'privacy_recovery_replay_receipts',
    'privacy_recovery_replay_effects',
    'privacy_recovery_replay_purge_obligations',
    'gift_delivery_orders',
    'gift_delivery_order_events',
    'gift_address_draft_consent_events',
    'gift_address_drafts',
    'gift_address_vault_entries',
    'gift_address_vault_access_events',
    'ad_consent_preferences',
    'ad_consent_history',
    'identity_l3_consents',
    'identity_l3_consent_events',
    'identity_l3_upload_tokens',
    'identity_l3_submissions',
    'identity_l3_media_purge_jobs',
    'profiles',
    'photo_assets',
    'profile_voice_intros',
    'profile_voice_intro_consents',
    'profile_voice_intro_consent_events',
    'private_photo_purge_queue',
    'private_voice_intro_purge_queue',
    'users'
  ];

  const env = {
    NODE_ENV: 'test',
    PRIVACY_RECOVERY_RESTORE_ISOLATED: 'true',
    PRIVACY_RECOVERY_RESTORE_DATABASE_NAME: databaseName,
    PRIVACY_RECOVERY_RESTORE_DATABASE_ROLE: replayRoleName,
    PRIVACY_RECOVERY_RESTORE_CONFIRMATION: 'ISOLATED_RESTORE_ONLY'
  };

  try {
    await admin.connect();
    adminConnected = true;
    const adminIdentity = await admin.query('SELECT current_user AS role_name');
    adminRoleName = adminIdentity.rows[0].role_name;

    await admin.query('CREATE ROLE ' + ownerRoleIdent + ' NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS');
    ownerRoleCreated = true;
    await admin.query('GRANT ' + ownerRoleIdent + ' TO ' + quoteIdentifier(adminRoleName) + ' WITH SET TRUE, INHERIT FALSE');
    await admin.query('CREATE DATABASE ' + databaseIdent + ' OWNER ' + ownerRoleIdent);
    databaseCreated = true;
    await admin.query('CREATE ROLE ' + replayRoleIdent + ' LOGIN NOINHERIT PASSWORD ' + quoteLiteral(replayPassword) +
      ' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS');
    replayRoleCreated = true;
    await admin.query('REVOKE TEMPORARY ON DATABASE ' + databaseIdent + ' FROM PUBLIC');

    const targetAdminUrl = new URL(adminUrl);
    targetAdminUrl.pathname = '/' + databaseName;
    adminTarget = new Client({ connectionString: targetAdminUrl.toString() });
    await adminTarget.connect();
    await adminTarget.query('GRANT USAGE ON SCHEMA public TO ' + replayRoleIdent);
    await adminTarget.query('GRANT CONNECT ON DATABASE ' + databaseIdent + ' TO ' + replayRoleIdent);
    await adminTarget.query('SET ROLE ' + ownerRoleIdent);
    for (const tableName of tables) {
      if (tableName === 'privacy_recovery_events') {
        await adminTarget.query(
          'CREATE TABLE public.privacy_recovery_events (' +
          'ledger_sequence bigint PRIMARY KEY, event_id uuid NOT NULL UNIQUE, schema_version smallint NOT NULL, ' +
          'event_type text NOT NULL, subject_ref text NOT NULL, resource_ref text, ' +
          'occurred_at timestamptz NOT NULL, received_at timestamptz NOT NULL)'
        );
        continue;
      }
      if (tableName === 'privacy_recovery_restore_imports') {
        await adminTarget.query(
          'CREATE TABLE public.privacy_recovery_restore_imports (' +
          'snapshot_id text PRIMARY KEY, manifest_sha256 text NOT NULL, ledger_archive_sha256 text NOT NULL, ' +
          'snapshot_ledger_sequence bigint NOT NULL, through_sequence bigint NOT NULL, event_count integer NOT NULL)'
        );
        continue;
      }
      const idType = sequenceTables.has(tableName) ? 'bigserial' : 'integer';
      await adminTarget.query(
        'CREATE TABLE public.' + quoteIdentifier(tableName) +
        ' (id ' + idType + ' PRIMARY KEY, user_id uuid, actor_user_id uuid, token_hash text, consumed_at timestamptz, revoked_at timestamptz, ' +
        'order_id uuid, recipient_user_id uuid, vault_ref text, ciphertext text, event_type text, ' +
        'consent_version integer, occurred_at timestamptz, recorded_txid bigint)'
      );
    }
    await adminTarget.query(
      `INSERT INTO public.privacy_recovery_restore_imports
        (snapshot_id, manifest_sha256, ledger_archive_sha256,
         snapshot_ledger_sequence, through_sequence, event_count)
       VALUES ('20261205T120000Z', $1, $2, 0, 1, 1)`,
      ['a'.repeat(64), 'b'.repeat(64)]
    );
    await adminTarget.query('RESET ROLE');

    const provision = spawnSync('psql', [
      targetAdminUrl.toString(),
      '-X',
      '-v', 'ON_ERROR_STOP=1',
      '-v', 'owner_role=' + ownerRoleName,
      '-v', 'replay_role=' + replayRoleName,
      '-f', scriptPath
    ], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(provision.error, undefined, provision.error?.message);
    assert.equal(provision.status, 0, provision.stderr || provision.stdout);

    replay = new Client({
      connectionString: roleUrl(adminUrl, databaseName, replayRoleName, replayPassword)
    });
    await replay.connect();
    assert.deepEqual(await assertPrivacyRecoveryReplayTarget(replay, env), {
      databaseName,
      databaseRole: replayRoleName,
      replayRole: true,
      writeScope: 'allowlisted'
    });
    const stagingPrivileges = await replay.query(
      `SELECT has_table_privilege(current_user, 'public.privacy_recovery_events', 'INSERT') AS can_stage,
              has_table_privilege(current_user, 'public.privacy_recovery_events', 'UPDATE') AS can_update,
              has_table_privilege(current_user, 'public.privacy_recovery_events', 'DELETE') AS can_delete,
              has_table_privilege(current_user, 'public.privacy_recovery_events', 'TRUNCATE') AS can_truncate,
              has_table_privilege(current_user, 'public.privacy_recovery_restore_imports', 'SELECT') AS can_read_import,
              has_table_privilege(current_user, 'public.privacy_recovery_restore_imports', 'INSERT') AS can_record_import,
              has_table_privilege(current_user, 'public.privacy_recovery_restore_imports', 'UPDATE') AS can_update_import,
              has_table_privilege(current_user, 'public.privacy_recovery_restore_imports', 'DELETE') AS can_delete_import,
              has_table_privilege(current_user, 'public.privacy_recovery_restore_imports', 'TRUNCATE') AS can_truncate_import`
    );
    assert.deepEqual(stagingPrivileges.rows[0], {
      can_stage: true, can_update: false, can_delete: false, can_truncate: false,
      can_read_import: true, can_record_import: false,
      can_update_import: false, can_delete_import: false, can_truncate_import: false
    });
    const importEvent = {
      sequence: 1,
      event_id: '123e4567-e89b-42d3-a456-426614174000',
      schema_version: 1,
      event_type: 'private_photo_erasure_requested',
      subject_ref: 'a'.repeat(64),
      resource_ref: 'b'.repeat(64),
      occurred_at: '2026-11-14T08:00:00.000Z',
      received_at: '2026-11-14T08:00:01.000Z'
    };
    const verifiedLedger = {
      snapshotId: '20261205T120000Z',
      manifestSha256: 'a'.repeat(64),
      ledgerArchiveSha256: 'b'.repeat(64),
      snapshotLedgerSequence: 0,
      throughSequence: 1,
      eventCount: 1,
      events: [importEvent]
    };
    const staged = await stagePrivacyRecoveryEvents(replay, {
      snapshotLedgerSequence: 0,
      env,
      events: [importEvent],
      verifiedLedger
    });
    assert.deepEqual(staged, {
      snapshotLedgerSequence: 0, stagedCount: 1, alreadyPresentCount: 0,
      throughSequence: 1, restoreSnapshotMarkerVerified: true
    });
    const importRecord = await replay.query(
      'SELECT snapshot_id, manifest_sha256, ledger_archive_sha256, snapshot_ledger_sequence, through_sequence, event_count FROM public.privacy_recovery_restore_imports'
    );
    assert.deepEqual(importRecord.rows[0], {
      snapshot_id: '20261205T120000Z', manifest_sha256: 'a'.repeat(64),
      ledger_archive_sha256: 'b'.repeat(64), snapshot_ledger_sequence: '0',
      through_sequence: '1', event_count: 1
    });
    const retried = await stagePrivacyRecoveryEvents(replay, {
      snapshotLedgerSequence: 0, env, events: [importEvent], verifiedLedger
    });
    assert.deepEqual(retried, {
      snapshotLedgerSequence: 0, stagedCount: 0, alreadyPresentCount: 1,
      throughSequence: 1, restoreSnapshotMarkerVerified: true
    });
    await assert.rejects(stagePrivacyRecoveryEvents(replay, {
      snapshotLedgerSequence: 0, env, events: [importEvent],
      verifiedLedger: { ...verifiedLedger, manifestSha256: 'c'.repeat(64) }
    }), /privacy_recovery_stage_restore_snapshot_marker_missing_or_mismatched/);
    await assert.rejects(
      replay.query('UPDATE public.privacy_recovery_events SET event_type = event_type WHERE ledger_sequence = 1'),
      /permission denied/
    );
    await assert.rejects(
      replay.query('DELETE FROM public.privacy_recovery_events WHERE ledger_sequence = 1'),
      /permission denied/
    );
    await assert.rejects(
      replay.query('UPDATE public.privacy_recovery_restore_imports SET manifest_sha256 = manifest_sha256'),
      /permission denied/
    );
    await assert.rejects(
      replay.query('DELETE FROM public.privacy_recovery_restore_imports'),
      /permission denied/
    );

    await replay.query('INSERT INTO public.privacy_recovery_replay_receipts (id) VALUES (1)');
    await replay.query('INSERT INTO public.gift_delivery_order_events DEFAULT VALUES');
    await replay.query('SELECT user_id, consumed_at, revoked_at FROM public.identity_l3_upload_tokens');
    await replay.query('SELECT order_id, recipient_user_id, vault_ref FROM public.gift_address_vault_entries');
    await replay.query('SELECT user_id, event_type, consent_version, occurred_at, recorded_txid FROM public.profile_voice_intro_consent_events');
    await replay.query('SELECT user_id, actor_user_id, event_type, consent_version, occurred_at, recorded_txid FROM public.identity_l3_consent_events');
    await assert.rejects(
      replay.query('SELECT token_hash FROM public.identity_l3_upload_tokens'),
      /permission denied/
    );
    await assert.rejects(
      replay.query('SELECT ciphertext FROM public.gift_address_vault_entries'),
      /permission denied/
    );
    await assert.rejects(
      replay.query('UPDATE public.privacy_recovery_replay_receipts SET id = 2 WHERE id = 1'),
      /permission denied/
    );
    await assert.rejects(
      replay.query('DELETE FROM public.gift_delivery_order_events'),
      /permission denied/
    );
    await assert.rejects(
      replay.query('TRUNCATE TABLE public.privacy_recovery_replay_receipts'),
      /permission denied/
    );
    await assert.rejects(
      replay.query('CREATE TABLE public.replay_role_ddl_forbidden (id integer)'),
      /permission denied/
    );
    await assert.rejects(
      replay.query('SELECT * FROM public.private_photo_purge_queue'),
      /permission denied/
    );
  } finally {
    if (replay) await replay.end().catch(() => {});
    if (adminTarget) await adminTarget.end().catch(() => {});
    if (adminConnected) {
      if (databaseCreated) {
        await admin.query('REVOKE CONNECT ON DATABASE ' + databaseIdent + ' FROM PUBLIC').catch(() => {});
        await admin.query('DROP DATABASE IF EXISTS ' + databaseIdent + ' WITH (FORCE)').catch(() => {});
      }
      if (replayRoleCreated) await admin.query('DROP ROLE IF EXISTS ' + replayRoleIdent).catch(() => {});
      if (ownerRoleCreated) {
        await admin.query('REVOKE ' + ownerRoleIdent + ' FROM ' + quoteIdentifier(adminRoleName)).catch(() => {});
        await admin.query('DROP ROLE IF EXISTS ' + ownerRoleIdent).catch(() => {});
      }
      await admin.end().catch(() => {});
    }
  }
});
