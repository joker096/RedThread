import pg from 'pg';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { loadVerifiedPrivacyLedgerFromBundle } from './verify-encrypted-backups.js';
import { stagePrivacyRecoveryEvents } from '../server/privacyRecoveryReplay.js';
import { assertPrivacyRecoveryRestoreTargetConfig } from '../server/privacyRecoveryTargetGuard.js';

const { Pool } = pg;

export async function importPrivacyRecoveryBundle({
  bundleDirectory,
  env = process.env,
  pool,
  loadBundle = loadVerifiedPrivacyLedgerFromBundle,
  stageEvents = stagePrivacyRecoveryEvents
}) {
  if (typeof bundleDirectory !== 'string' || !bundleDirectory ||
      env.NODE_ENV === 'production' ||
      env.PRIVACY_RECOVERY_RESTORE_ISOLATED !== 'true' ||
      typeof env.DATABASE_URL !== 'string' || !env.DATABASE_URL ||
      typeof env.BACKUP_MANIFEST_HMAC_SECRET !== 'string' ||
      env.BACKUP_MANIFEST_HMAC_SECRET.length < 32 ||
      typeof env.PRIVACY_LEDGER_AGE_IDENTITY_FILE !== 'string' ||
      !env.PRIVACY_LEDGER_AGE_IDENTITY_FILE ||
      !pool || typeof pool.connect !== 'function') {
    throw new Error('privacy_recovery_bundle_import_configuration_invalid');
  }
  assertPrivacyRecoveryRestoreTargetConfig(env);

  const verifiedLedger = await loadBundle(bundleDirectory, {
    manifestHmacSecret: env.BACKUP_MANIFEST_HMAC_SECRET,
    ageIdentityFile: env.PRIVACY_LEDGER_AGE_IDENTITY_FILE
  });
  const client = await pool.connect();
  try {
    const staged = await stageEvents(client, {
      snapshotLedgerSequence: verifiedLedger.snapshotLedgerSequence,
      events: verifiedLedger.events,
      env,
      verifiedLedger
    });
    client.release();
    return {
      snapshotId: verifiedLedger.snapshotId,
      manifestSha256: verifiedLedger.manifestSha256,
      ledgerArchiveSha256: verifiedLedger.ledgerArchiveSha256,
      snapshotLedgerSequence: verifiedLedger.snapshotLedgerSequence,
      throughSequence: verifiedLedger.throughSequence,
      eventCount: verifiedLedger.eventCount,
      ...staged
    };
  } catch (error) {
    client.release(error?.discardClient ? error : undefined);
    throw error;
  }
}

async function main() {
  const [bundleDirectory, ...extra] = process.argv.slice(2);
  if (!bundleDirectory || extra.length || !process.env.DATABASE_URL) {
    throw new Error('usage: node scripts/import-privacy-recovery-bundle.mjs <authenticated-v5-bundle-directory>');
  }
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
    ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined
  });
  try {
    const result = await importPrivacyRecoveryBundle({ bundleDirectory, env: process.env, pool });
    process.stdout.write(JSON.stringify(result, null, 2) + String.fromCharCode(10));
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    process.stderr.write((error.message || 'privacy_recovery_bundle_import_failed') + String.fromCharCode(10));
    process.exitCode = 1;
  });
}
