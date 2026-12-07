import { assertPrivacyRecoveryAdmission } from './privacyRecoveryAdmissionGuard.js';
assertPrivacyRecoveryAdmission();
import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { sweepPrivateMediaOrphans } from './privateMediaOrphanSweep.js';

const { Pool } = pg;

export async function runPrivateMediaOrphanSweep({
  databaseUrl = process.env.DATABASE_URL,
  photoStorageRoot = process.env.PHOTO_STORAGE_DIR,
  voiceIntroStorageRoot = process.env.VOICE_INTRO_STORAGE_DIR,
  pool: suppliedPool
} = {}) {
  if (!databaseUrl && !suppliedPool) throw new Error('DATABASE_URL is required');
  const pool = suppliedPool || new Pool({
    connectionString: databaseUrl,
    max: 2,
    connectionTimeoutMillis: 5_000,
    ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined
  });
  try {
    return await sweepPrivateMediaOrphans(pool, {
      photoStorageRoot,
      voiceIntroStorageRoot
    });
  } finally {
    if (!suppliedPool) await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runPrivateMediaOrphanSweep()
    .then(summary => {
      console.log('Private media orphan sweep:', JSON.stringify(summary));
      if (summary.failures > 0) process.exitCode = 2;
    })
    .catch(error => {
      console.error('Private media orphan sweep failed:', error?.message || 'unknown error');
      process.exitCode = 1;
    });
}
