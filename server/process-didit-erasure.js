import { assertPrivacyRecoveryAdmission } from './privacyRecoveryAdmissionGuard.js';
assertPrivacyRecoveryAdmission();
import 'dotenv/config';
import pg from 'pg';
import { processDiditErasureJobs } from './diditErasureWorker.js';

const { Pool } = pg;
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for Didit erasure');
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 2,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 30_000,
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined
});
try {
  const result = await processDiditErasureJobs({
    pool,
    limit: Number.parseInt(process.env.DIDIT_ERASURE_BATCH_SIZE || '10', 10)
  });
  process.stdout.write(`${JSON.stringify(result)}\\n`);
} catch (error) {
  process.stderr.write(`Didit erasure worker failed: ${error?.message || 'unknown_error'}\\n`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
