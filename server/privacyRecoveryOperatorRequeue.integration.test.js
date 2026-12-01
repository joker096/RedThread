import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const { Pool } = pg;

test('operator requeue preserves immutable identities and requires append-only audit', {
  skip: !process.env.DATABASE_URL ? 'DATABASE_URL is not configured' : false,
  timeout: 30_000
}, async t => {
  const adminPool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  const admin = await adminPool.connect();
  const eventId = randomUUID();
  const userId = randomUUID();
  const submissionId = randomUUID();
  const ticket = `IR-${randomUUID()}`;
  const operatorLogin = `vow_requeue_test_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const operatorPassword = `${randomUUID()}-${randomUUID()}`;
  let operatorPool;
  let operator;
  let fixtureCommitted = false;
  let jobId;

  try {
    const identity = await admin.query('SELECT rolsuper FROM pg_roles WHERE rolname = session_user');
    if (!identity.rows[0]?.rolsuper) {
      t.skip('requires a disposable PostgreSQL superuser to provision an isolated test login');
      return;
    }

    await admin.query('BEGIN');
    await admin.query(
      `CREATE ROLE "${operatorLogin}" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${operatorPassword}'`
    );
    await admin.query(`GRANT vow_privacy_recovery_operator TO "${operatorLogin}"`);
    await admin.query(`GRANT SELECT, UPDATE ON privacy_recovery_ledger_outbox, identity_l3_media_purge_jobs TO "${operatorLogin}"`);
    await admin.query(`GRANT SELECT, UPDATE ON privacy_recovery_operator_requeue_audit TO "${operatorLogin}"`);

    const payload = {
      event_id: eventId, schema_version: 1, event_type: 'account_erasure_requested',
      subject_ref: 'a'.repeat(64), occurred_at: new Date().toISOString()
    };
    await admin.query(
      `INSERT INTO privacy_recovery_ledger_outbox
         (event_id, event_payload, status, attempts, last_error_code)
       VALUES ($1, $2::jsonb, 'dead', 12, 'privacy_recovery_delivery_failed')`,
      [eventId, JSON.stringify(payload)]
    );

    await admin.query('INSERT INTO users (id, email) VALUES ($1, $2)', [
      userId, `privacy-requeue-${userId}@example.invalid`
    ]);
    await admin.query('INSERT INTO identity_l3_submissions (id, user_id) VALUES ($1, $2)', [submissionId, userId]);
    await admin.query(`UPDATE identity_l3_submissions SET status = 'upload_authorized' WHERE id = $1`, [submissionId]);
    await admin.query(
      `UPDATE identity_l3_submissions
          SET status = 'uploaded', storage_object_key = $2, media_sha256 = $3,
              media_mime_type = 'video/mp4', media_size_bytes = 1024,
              media_duration_seconds = 30, uploaded_at = statement_timestamp()
        WHERE id = $1`,
      [submissionId, `l3/${submissionId}.age`, 'b'.repeat(64)]
    );
    await admin.query(`UPDATE identity_l3_submissions SET status = 'failed' WHERE id = $1`, [submissionId]);
    const job = await admin.query(
      `UPDATE identity_l3_media_purge_jobs
          SET status = 'failed', attempts = 5, last_error_code = 'l3_storage_root_missing'
        WHERE submission_id = $1 RETURNING id`,
      [submissionId]
    );
    assert.equal(job.rowCount, 1);
    jobId = job.rows[0].id;
    await admin.query('COMMIT');
    fixtureCommitted = true;

    const operatorUrl = new URL(process.env.DATABASE_URL);
    operatorUrl.username = operatorLogin;
    operatorUrl.password = operatorPassword;
    operatorPool = new Pool({
      connectionString: operatorUrl.toString(),
      max: 1,
      connectionTimeoutMillis: 5000
    });
    operator = await operatorPool.connect();
    await operator.query('BEGIN');

    await operator.query('SAVEPOINT direct_outbox_bypass');
    await assert.rejects(
      operator.query(
        `UPDATE privacy_recovery_ledger_outbox
            SET status = 'pending', attempts = 0, last_error_code = NULL
          WHERE event_id = $1`,
        [eventId]
      ),
      error => error.code === '42501',
      'direct dead-to-pending transition must require a same-transaction audit row'
    );
    await operator.query('ROLLBACK TO SAVEPOINT direct_outbox_bypass');

    await operator.query('SAVEPOINT direct_l3_bypass');
    await assert.rejects(
      operator.query(
        `UPDATE identity_l3_media_purge_jobs
            SET status = 'queued', attempts = 0, last_error_code = NULL
          WHERE id = $1`,
        [jobId]
      ),
      error => error.code === '42501',
      'direct failed-to-queued transition must require a same-transaction audit row'
    );
    await operator.query('ROLLBACK TO SAVEPOINT direct_l3_bypass');

    await operator.query('SET ROLE vow_privacy_recovery_operator');
    await operator.query(
      'SELECT public.requeue_privacy_recovery_ledger_outbox($1, $2, $3)',
      [eventId, ticket, 'Confirmed Ledger endpoint and repaired credentials']
    );
    const outbox = await operator.query(
      'SELECT status, attempts, event_payload FROM privacy_recovery_ledger_outbox WHERE event_id = $1',
      [eventId]
    );
    assert.equal(outbox.rows[0].status, 'pending');
    assert.equal(outbox.rows[0].attempts, 0);
    assert.deepEqual(outbox.rows[0].event_payload, payload);

    await operator.query(
      'SELECT public.requeue_identity_l3_media_purge_job($1, $2, $3)',
      [jobId, ticket, 'Confirmed encrypted storage root is healthy']
    );
    const l3 = await operator.query(
      'SELECT status, attempts, submission_id, user_id FROM identity_l3_media_purge_jobs WHERE id = $1',
      [jobId]
    );
    assert.equal(l3.rows[0].status, 'queued');
    assert.equal(l3.rows[0].attempts, 0);
    assert.equal(l3.rows[0].submission_id, submissionId);
    assert.equal(l3.rows[0].user_id, userId);

    const audit = await operator.query(
      `SELECT target_type, target_id, from_status, to_status, from_attempts, to_attempts,
              actor, ticket_ref, reason
         FROM privacy_recovery_operator_requeue_audit
        WHERE ticket_ref = $1 ORDER BY target_type`,
      [ticket]
    );
    assert.equal(audit.rowCount, 2);
    assert.deepEqual(audit.rows.map(row => row.target_type), ['identity_l3_purge', 'ledger_outbox']);
    assert.ok(audit.rows.every(row => row.actor === operatorLogin));

    await operator.query('RESET ROLE');
    await assert.rejects(
      operator.query(
        'UPDATE privacy_recovery_operator_requeue_audit SET reason = $2 WHERE ticket_ref = $1',
        [ticket, 'tampered audit reason']
      ),
      error => error.code === '55000',
      'operator audit must reject UPDATE even for a login with table UPDATE privilege'
    );
    await operator.query('ROLLBACK');
  } finally {
    if (operator) {
      await operator.query('ROLLBACK').catch(() => {});
      operator.release();
    }
    if (operatorPool) await operatorPool.end();
    if (fixtureCommitted) {
      await admin.query('BEGIN').catch(() => {});
      await admin.query(
        `UPDATE identity_l3_submissions
            SET storage_object_key = NULL, media_purged_at = statement_timestamp()
          WHERE id = $1 AND storage_object_key IS NOT NULL AND media_purged_at IS NULL`,
        [submissionId]
      );
      await admin.query(
        `UPDATE identity_l3_media_purge_jobs
            SET status = 'processing', lease_token = $2,
                lease_expires_at = statement_timestamp() + interval '1 minute'
          WHERE id = $1 AND status = 'failed'`,
        [jobId, randomUUID()]
      );
      await admin.query(
        `UPDATE identity_l3_media_purge_jobs
            SET status = 'completed', lease_token = NULL, lease_expires_at = NULL,
                completed_at = statement_timestamp(), last_error_code = NULL
          WHERE id = $1 AND status = 'processing'`,
        [jobId]
      );
      await admin.query('SET CONSTRAINTS identity_l3_submission_requires_completed_purge_job IMMEDIATE');
      await admin.query('DELETE FROM identity_l3_submissions WHERE id = $1', [submissionId]);
      await admin.query(`UPDATE users SET status = 'deleted' WHERE id = $1`, [userId]);
      await admin.query('DELETE FROM users WHERE id = $1', [userId]);
      await admin.query('DELETE FROM privacy_recovery_ledger_outbox WHERE event_id = $1', [eventId]);
      await admin.query(`DROP OWNED BY "${operatorLogin}"`);
      await admin.query(`REVOKE vow_privacy_recovery_operator FROM "${operatorLogin}"`);
      await admin.query(`DROP ROLE "${operatorLogin}"`);
      await admin.query('COMMIT');
    }
    admin.release();
    await adminPool.end();
  }
});
