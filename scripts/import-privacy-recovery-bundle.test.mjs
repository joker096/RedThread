import test from 'node:test';
import assert from 'node:assert/strict';
import { importPrivacyRecoveryBundle } from './import-privacy-recovery-bundle.mjs';

const env = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://restore:test@127.0.0.1/vow_restore_test',
  BACKUP_MANIFEST_HMAC_SECRET: 'bundle-manifest-test-secret-with-at-least-32-bytes',
  PRIVACY_LEDGER_AGE_IDENTITY_FILE: '/secure/age-identity.txt',
  PRIVACY_RECOVERY_RESTORE_ISOLATED: 'true',
  PRIVACY_RECOVERY_RESTORE_DATABASE_NAME: 'vow_restore_test',
  PRIVACY_RECOVERY_RESTORE_DATABASE_ROLE: 'vow_restore_replay_test',
  PRIVACY_RECOVERY_RESTORE_CONFIRMATION: 'ISOLATED_RESTORE_ONLY'
};

test('imports only events and watermark returned by the authenticated bundle loader', async () => {
  const events = [{ sequence: 1, event_id: '123e4567-e89b-42d3-a456-426614174000' }];
  const verifiedLedger = {
    snapshotId: '20261205T120000Z',
    manifestSha256: 'a'.repeat(64),
    ledgerArchiveSha256: 'b'.repeat(64),
    snapshotLedgerSequence: 0,
    throughSequence: 1,
    eventCount: 1,
    events
  };
  const calls = [];
  const client = { release: error => calls.push({ release: true, error }) };
  const pool = { connect: async () => client };
  const result = await importPrivacyRecoveryBundle({
    bundleDirectory: '/private/backups/20261205T120000Z',
    env,
    pool,
    loadBundle: async (...args) => {
      calls.push({ load: args });
      return verifiedLedger;
    },
    stageEvents: async (...args) => {
      calls.push({ stage: args });
      return { stagedCount: 1, alreadyPresentCount: 0 };
    }
  });
  assert.equal(calls[0].load[0], '/private/backups/20261205T120000Z');
  assert.equal(calls[0].load[1].manifestHmacSecret, env.BACKUP_MANIFEST_HMAC_SECRET);
  assert.equal(calls[0].load[1].ageIdentityFile, env.PRIVACY_LEDGER_AGE_IDENTITY_FILE);
  assert.equal(calls[1].stage[1].snapshotLedgerSequence, 0);
  assert.deepEqual(calls[1].stage[1].events, events);
  assert.equal(calls[1].stage[1].verifiedLedger, verifiedLedger);
  assert.deepEqual(result, {
    snapshotId: verifiedLedger.snapshotId,
    manifestSha256: verifiedLedger.manifestSha256,
    ledgerArchiveSha256: verifiedLedger.ledgerArchiveSha256,
    snapshotLedgerSequence: 0,
    throughSequence: 1,
    eventCount: 1,
    stagedCount: 1,
    alreadyPresentCount: 0
  });
  assert.equal(calls[2].release, true);
  assert.equal(calls[2].error, undefined);
});

test('does not connect to PostgreSQL when bundle authentication fails', async () => {
  let connected = false;
  await assert.rejects(importPrivacyRecoveryBundle({
    bundleDirectory: '/private/backups/20261205T120000Z',
    env,
    pool: { connect: async () => { connected = true; } },
    loadBundle: async () => { throw new Error('manifest_authentication_failed'); }
  }), /manifest_authentication_failed/);
  assert.equal(connected, false);
});

test('rejects production or unisolated import before reading the bundle', async () => {
  let loaded = false;
  await assert.rejects(importPrivacyRecoveryBundle({
    bundleDirectory: '/private/backups/20261205T120000Z',
    env: { ...env, PRIVACY_RECOVERY_RESTORE_ISOLATED: 'false' },
    pool: { connect: async () => ({ release() {} }) },
    loadBundle: async () => { loaded = true; }
  }), /privacy_recovery_bundle_import_configuration_invalid/);
  assert.equal(loaded, false);
});
