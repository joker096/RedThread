import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const { Pool } = pg;

test('Didit erasure jobs and provider receipts survive without a users foreign key and remain append-only', {
  skip: !process.env.DATABASE_URL,
  timeout: 15_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  const vendorData = randomUUID();
  const sessionId = randomUUID();
  const instructionId = `vow-account-erasure:${vendorData}`;
  try {
    await client.query('BEGIN');
    await client.query(
      'INSERT INTO identity_verification_erasure_jobs (vendor_data, instruction_id) VALUES ($1, $2)',
      [vendorData, instructionId]
    );
    await client.query(
      `INSERT INTO identity_verification_erasure_session_receipts
         (vendor_data, session_id, instruction_id, status)
       VALUES ($1, $2, $3, 'requested')`,
      [vendorData, sessionId, instructionId]
    );
    await client.query(
      `UPDATE identity_verification_erasure_session_receipts
          SET status = 'provider_accepted', provider_response_received = TRUE,
              face_retention_outcome = 'deleted', deleted_child_verifications = 0
        WHERE vendor_data = $1 AND session_id = $2`,
      [vendorData, sessionId]
    );
    await client.query(
      `UPDATE identity_verification_erasure_session_receipts
          SET status = 'absence_verified', absence_verified_at = statement_timestamp()
        WHERE vendor_data = $1 AND session_id = $2`,
      [vendorData, sessionId]
    );
    await client.query(
      `INSERT INTO identity_verification_erasure_user_receipts
         (vendor_data, attempt, instruction_id, provider_deleted_count)
       VALUES ($1, 1, $2, 1)`,
      [vendorData, instructionId]
    );
    await client.query(
      `UPDATE identity_verification_erasure_jobs
          SET status = 'processing', lease_token = $2,
              lease_expires_at = statement_timestamp() + INTERVAL '1 minute'
        WHERE vendor_data = $1`,
      [vendorData, randomUUID()]
    );
    await client.query(
      `UPDATE identity_verification_erasure_jobs
          SET status = 'completed', lease_token = NULL, lease_expires_at = NULL,
              completed_at = statement_timestamp()
        WHERE vendor_data = $1`,
      [vendorData]
    );
    await client.query(
      `UPDATE identity_verification_erasure_jobs
          SET status = 'queued', completed_at = NULL, next_attempt_at = statement_timestamp()
        WHERE vendor_data = $1`,
      [vendorData]
    );

    await client.query('SAVEPOINT didit_receipt_immutable');
    await assert.rejects(
      client.query(
        'UPDATE identity_verification_erasure_session_receipts SET face_retention_outcome = \'none\' WHERE vendor_data = $1 AND session_id = $2',
        [vendorData, sessionId]
      ),
      error => error.code === '55000'
    );
    await client.query('ROLLBACK TO SAVEPOINT didit_receipt_immutable');
    await client.query('RELEASE SAVEPOINT didit_receipt_immutable');

    await client.query('SAVEPOINT didit_job_delete_guard');
    await assert.rejects(
      client.query('DELETE FROM identity_verification_erasure_jobs WHERE vendor_data = $1', [vendorData]),
      error => error.code === '55000'
    );
    await client.query('ROLLBACK TO SAVEPOINT didit_job_delete_guard');
    await client.query('RELEASE SAVEPOINT didit_job_delete_guard');

    const receipt = await client.query(
      `SELECT status, provider_response_received, absence_verified_at
         FROM identity_verification_erasure_session_receipts
        WHERE vendor_data = $1 AND session_id = $2`,
      [vendorData, sessionId]
    );
    assert.equal(receipt.rows[0]?.status, 'absence_verified');
    assert.equal(receipt.rows[0]?.provider_response_received, true);
    assert.ok(receipt.rows[0]?.absence_verified_at);
    const job = await client.query(
      'SELECT status FROM identity_verification_erasure_jobs WHERE vendor_data = $1',
      [vendorData]
    );
    assert.equal(job.rows[0]?.status, 'queued');
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
