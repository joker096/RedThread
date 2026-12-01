import pg from 'pg';
import { pathToFileURL } from 'node:url';

const { Pool } = pg;

export async function assertPrivacyLedgerBackupReady(pool) {
  if (!pool || typeof pool.query !== 'function') {
    throw new TypeError('privacy_ledger_backup_preflight_pool_required');
  }
  const result = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM privacy_recovery_ledger_intents)::bigint AS pending_intents,
       (SELECT COUNT(*) FROM privacy_recovery_ledger_outbox WHERE status <> 'acknowledged')::bigint AS undelivered_outbox,
       (SELECT COUNT(*) FROM privacy_recovery_operations WHERE status <> 'applied')::bigint AS unapplied_operations,
       (SELECT COUNT(*) FROM gift_address_drafts WHERE expires_at <= statement_timestamp())::bigint AS expired_gift_drafts,
       (SELECT COUNT(*) FROM provider_verification_documents)::bigint AS provider_verification_documents,
       GREATEST(
         (SELECT COALESCE(MAX(ledger_sequence), 0) FROM privacy_recovery_ledger_outbox WHERE status = 'acknowledged'),
         (SELECT COALESCE(MAX(ledger_sequence), 0) FROM privacy_recovery_operations WHERE status = 'applied')
       )::bigint AS max_acknowledged_sequence`
  );
  const row = result.rows?.[0];
  if (!row) throw new Error('privacy_ledger_backup_preflight_result_missing');
  const counts = {
    pendingIntents: Number(row.pending_intents),
    undeliveredOutbox: Number(row.undelivered_outbox),
    unappliedOperations: Number(row.unapplied_operations),
    expiredGiftDrafts: Number(row.expired_gift_drafts),
    providerVerificationDocuments: Number(row.provider_verification_documents),
    maxAcknowledgedSequence: Number(row.max_acknowledged_sequence)
  };
  if (Object.values(counts).some(value => !Number.isSafeInteger(value) || value < 0)) {
    throw new Error('privacy_ledger_backup_preflight_count_invalid');
  }
  if (counts.pendingIntents || counts.undeliveredOutbox || counts.unappliedOperations || counts.expiredGiftDrafts || counts.providerVerificationDocuments) {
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
    process.stdout.write(JSON.stringify(counts) + '\n');
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    process.stderr.write(
      'Privacy Ledger backup preflight failed: ' +
      (error?.message || 'unknown error') +
      (error?.counts ? ' ' + JSON.stringify(error.counts) : '') + '\n'
    );
    process.exitCode = 78;
  });
}
