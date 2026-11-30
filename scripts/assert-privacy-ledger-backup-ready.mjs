import pg from 'pg';

const { Pool } = pg;

export async function assertPrivacyLedgerBackupReady(pool) {
  if (!pool || typeof pool.query !== 'function') {
    throw new TypeError('privacy_ledger_backup_preflight_pool_required');
  }
  const result = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM privacy_recovery_ledger_intents)::bigint AS pending_intents,
       (SELECT COUNT(*) FROM privacy_recovery_ledger_outbox WHERE status <> 'acknowledged')::bigint AS undelivered_outbox,
       (SELECT COUNT(*) FROM privacy_recovery_operations WHERE status <> 'applied')::bigint AS unapplied_operations`
  );
  const row = result.rows?.[0];
  if (!row) throw new Error('privacy_ledger_backup_preflight_result_missing');
  const counts = {
    pendingIntents: Number(row.pending_intents),
    undeliveredOutbox: Number(row.undelivered_outbox),
    unappliedOperations: Number(row.unapplied_operations)
  };
  if (Object.values(counts).some(value => !Number.isSafeInteger(value) || value < 0)) {
    throw new Error('privacy_ledger_backup_preflight_count_invalid');
  }
  if (counts.pendingIntents || counts.undeliveredOutbox || counts.unappliedOperations) {
    const error = new Error('privacy_ledger_backup_boundary_not_drained');
    error.counts = counts;
    throw error;
  }
  return counts;
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 5_000,
    ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined
  });
  try {
    const counts = await assertPrivacyLedgerBackupReady(pool);
    process.stdout.write('Privacy Ledger backup boundary ready: ' + JSON.stringify(counts) + '\\n');
  } finally {
    await pool.end();
  }
}

if (import.meta.url === new URL(process.argv[1], 'file:').href) {
  main().catch(error => {
    process.stderr.write(
      'Privacy Ledger backup preflight failed: ' +
      (error?.message || 'unknown error') +
      (error?.counts ? ' ' + JSON.stringify(error.counts) : '') + '\\n'
    );
    process.exitCode = 1;
  });
}
