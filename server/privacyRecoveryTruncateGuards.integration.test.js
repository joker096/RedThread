import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const { Pool } = pg;

test('privacy recovery evidence and delivery queues reject TRUNCATE CASCADE', {
  skip: !process.env.DATABASE_URL,
  timeout: 15_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  const tables = [
    'privacy_recovery_events',
    'privacy_recovery_replay_receipts',
    'privacy_recovery_replay_effects',
    'privacy_recovery_replay_purge_obligations',
    'privacy_recovery_replay_purge_completions',
    'privacy_recovery_ledger_outbox',
    'privacy_recovery_operations',
    'privacy_recovery_ledger_intents',
    'private_photo_purge_queue',
    'private_voice_intro_purge_queue',
    'gift_address_drafts',
    'gift_address_vault_entries',
    // Provider-document keys are the only durable locators for external
    // private objects; protect both the child table and its CASCADE parent.
    'provider_verification_documents',
    'partner_providers'
  ];
  try {
    await client.query('BEGIN');
    for (const table of tables) {
      await client.query('SAVEPOINT before_rejected_recovery_truncate');
      await assert.rejects(
        client.query(`TRUNCATE TABLE ${table} CASCADE`),
        error => error.code === '55000',
        `${table} must not be cleared through TRUNCATE CASCADE`
      );
      await client.query('ROLLBACK TO SAVEPOINT before_rejected_recovery_truncate');
      await client.query('RELEASE SAVEPOINT before_rejected_recovery_truncate');
    }
    await client.query('ROLLBACK');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
});
