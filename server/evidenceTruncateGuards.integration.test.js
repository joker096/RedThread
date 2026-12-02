import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const { Pool } = pg;

test('append-only consent and privacy-recovery operator audit histories reject TRUNCATE', {
  skip: !process.env.DATABASE_URL,
  timeout: 10_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const table of [
      'ad_consent_history',
      'profile_voice_intro_consent_events',
      'privacy_recovery_operator_requeue_audit'
    ]) {
      await client.query('SAVEPOINT before_rejected_evidence_truncate');
      await assert.rejects(
        client.query(`TRUNCATE TABLE ${table}`),
        error => error.code === '55000',
        `${table} must not be cleared through TRUNCATE`
      );
      await client.query('ROLLBACK TO SAVEPOINT before_rejected_evidence_truncate');
      await client.query('RELEASE SAVEPOINT before_rejected_evidence_truncate');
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
