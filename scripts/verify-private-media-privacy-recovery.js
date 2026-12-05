import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { assertPrivateMediaRootsReadOnly } from '../server/privacyRecoveryMountIsolation.js';
import { verifyPrivateMediaPrivacyRecovery } from '../server/privacyRecoveryMediaVerification.js';
import { assertPrivacyRecoveryRestoreTargetConfig } from '../server/privacyRecoveryTargetGuard.js';
import { loadVerifiedPrivacyLedgerFromBundle } from './verify-encrypted-backups.js';

const { Pool } = pg;

async function main() {
  const [bundleDirectory, ...extra] = process.argv.slice(2);
  if (!bundleDirectory || extra.length ||
      !process.env.BACKUP_MANIFEST_HMAC_SECRET ||
      !process.env.PRIVACY_LEDGER_AGE_IDENTITY_FILE) {
    throw new Error('usage: node scripts/verify-private-media-privacy-recovery.js <authenticated-v5-bundle-directory>; configure BACKUP_MANIFEST_HMAC_SECRET and PRIVACY_LEDGER_AGE_IDENTITY_FILE');
  }
  if (process.env.NODE_ENV === 'production' ||
      process.env.PRIVACY_RECOVERY_RESTORE_ISOLATED !== 'true') {
    throw new Error('privacy_recovery_verifier_requires_isolated_restore');
  }
  if (!process.env.DATABASE_URL) throw new Error('privacy_recovery_verifier_database_url_required');
  assertPrivacyRecoveryRestoreTargetConfig(process.env);
  const verifiedLedger = await loadVerifiedPrivacyLedgerFromBundle(bundleDirectory, {
    manifestHmacSecret: process.env.BACKUP_MANIFEST_HMAC_SECRET,
    ageIdentityFile: process.env.PRIVACY_LEDGER_AGE_IDENTITY_FILE
  });

  const storageRoots = {
    private_photo: process.env.PHOTO_STORAGE_DIR,
    private_voice_intro: process.env.VOICE_INTRO_STORAGE_DIR,
    identity_l3_media: process.env.IDENTITY_L3_STORAGE_DIR,
    identity_l3_temp: process.env.IDENTITY_L3_TEMP_DIR
  };
  for (const [name, root] of Object.entries(storageRoots)) {
    if (typeof root !== 'string' || !root.trim()) {
      throw new Error('privacy_recovery_verifier_storage_root_required:' + name);
    }
  }
  const mountInfo = await readFile('/proc/self/mountinfo', 'utf8');
  const mountIsolation = assertPrivateMediaRootsReadOnly({ mountInfo, storageRoots });
  process.stdout.write(JSON.stringify({ isolation: mountIsolation }) + String.fromCharCode(10));

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
    ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined
  });
  try {
    const result = await verifyPrivateMediaPrivacyRecovery({
      pool,
      env: process.env,
      verifiedLedger,
      storageRoots
    });
    process.stdout.write(JSON.stringify(result, null, 2) + String.fromCharCode(10));
    if (result.complete !== true) process.exitCode = 2;
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  process.stderr.write((error.message || 'privacy_recovery_verification_failed') + String.fromCharCode(10));
  process.exitCode = 1;
});
