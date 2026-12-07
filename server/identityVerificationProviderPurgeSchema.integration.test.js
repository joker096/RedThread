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
  const instructionId = `vow-account-erasure:${vendorData}:g1`;
  try {
    await client.query('BEGIN');
    await client.query(
      'INSERT INTO identity_verification_erasure_jobs (vendor_data, instruction_id) VALUES ($1, $2)',
      [vendorData, instructionId]
    );
    await client.query(
      `INSERT INTO identity_verification_erasure_session_receipts
         (vendor_data, session_id, instruction_id, deletion_generation, status)
       VALUES ($1, $2, $3, $4, 'requested')`,
      [vendorData, sessionId, instructionId, 1]
    );
    await client.query('SAVEPOINT didit_absence_without_receipt');
    await assert.rejects(
      client.query(
        `UPDATE identity_verification_erasure_session_receipts
            SET status = 'absence_verified', absence_verified_at = statement_timestamp()
          WHERE vendor_data = $1 AND deletion_generation = 1 AND session_id = $2`,
        [vendorData, sessionId]
      ),
      error => error.code === '23514'
    );
    await client.query('ROLLBACK TO SAVEPOINT didit_absence_without_receipt');
    await client.query('RELEASE SAVEPOINT didit_absence_without_receipt');

    await client.query(
      `UPDATE identity_verification_erasure_session_receipts
          SET status = 'provider_accepted', provider_response_received = TRUE,
              face_retention_outcome = 'deleted',
              biometric_template_uuid_is_null = TRUE,
              biometric_template_expires_at_is_null = TRUE,
              deleted_child_verifications = 0
        WHERE vendor_data = $1 AND session_id = $2`,
      [vendorData, sessionId]
    );
    await client.query(
      `UPDATE identity_verification_erasure_session_receipts
          SET status = 'absence_verified', absence_verified_at = statement_timestamp()
        WHERE vendor_data = $1 AND session_id = $2`,
      [vendorData, sessionId]
    );
    const noUserSessionId = randomUUID();
    await client.query(
      `INSERT INTO identity_verification_erasure_session_receipts
         (vendor_data, session_id, instruction_id, deletion_generation, status)
       VALUES ($1, $2, $3, 1, 'requested')`,
      [vendorData, noUserSessionId, instructionId]
    );
    await client.query(
      `UPDATE identity_verification_erasure_session_receipts
          SET status = 'provider_accepted', provider_response_received = TRUE,
              face_retention_outcome = 'ineligible_no_vendor_user',
              biometric_template_uuid_is_null = TRUE,
              biometric_template_expires_at_is_null = TRUE,
              deleted_child_verifications = 0
        WHERE vendor_data = $1 AND deletion_generation = 1 AND session_id = $2`,
      [vendorData, noUserSessionId]
    );
    await client.query(
      `UPDATE identity_verification_erasure_session_receipts
          SET status = 'absence_verified', absence_verified_at = statement_timestamp()
        WHERE vendor_data = $1 AND deletion_generation = 1 AND session_id = $2`,
      [vendorData, noUserSessionId]
    );
    const noUserReceipt = await client.query(
      `SELECT face_retention_outcome, status
         FROM identity_verification_erasure_session_receipts
        WHERE vendor_data = $1 AND deletion_generation = 1 AND session_id = $2`,
      [vendorData, noUserSessionId]
    );
    assert.deepEqual(noUserReceipt.rows[0], {
      face_retention_outcome: 'ineligible_no_vendor_user',
      status: 'absence_verified'
    });

    await client.query(
      `INSERT INTO identity_verification_erasure_user_receipts
         (vendor_data, attempt, instruction_id, deletion_generation, provider_deleted_count)
       VALUES ($1, 1, $2, 1, 1)`,
      [vendorData, instructionId]
    );
    await client.query(
      `UPDATE identity_verification_erasure_jobs
          SET status = 'processing', attempts = 1, lease_token = $2,
              lease_expires_at = statement_timestamp() + INTERVAL '1 minute'
        WHERE vendor_data = $1`,
      [vendorData, randomUUID()]
    );
    await client.query(
      `UPDATE identity_verification_erasure_jobs
          SET status = 'completed', lease_token = NULL, lease_expires_at = NULL,
              completed_at = statement_timestamp(), sessions_deleted = 2
        WHERE vendor_data = $1`,
      [vendorData]
    );
    await client.query(
      "INSERT INTO users (id, email, role) VALUES ($1, $2, 'member')",
      [vendorData, `didit-late-session-${vendorData}@example.invalid`]
    );
    const lateSessionReservationId = randomUUID();
    await client.query(
      `INSERT INTO identity_verification_session_reservations
         (user_id, environment, status)
       VALUES ($1, 'sandbox', 'reserved')`,
      [vendorData]
    );
    await client.query(
      `UPDATE identity_verification_session_reservations
          SET status = 'created', provider_session_id = $2,
              provider_confirmed_at = statement_timestamp()
        WHERE user_id = $1 AND status = 'reserved'`,
      [vendorData, lateSessionReservationId]
    );
    const reopened = await client.query(
      'SELECT public.reopen_identity_verification_erasure_job_for_late_session($1) AS reopened',
      [vendorData]
    );
    assert.equal(reopened.rows[0]?.reopened, true);
    const reopenedJob = await client.query(
      'SELECT deletion_generation, instruction_id, sessions_deleted FROM identity_verification_erasure_jobs WHERE vendor_data = $1',
      [vendorData]
    );
    assert.equal(reopenedJob.rows[0]?.deletion_generation, 2);
    assert.equal(reopenedJob.rows[0]?.instruction_id, `vow-account-erasure:${vendorData}:g2`);
    assert.equal(reopenedJob.rows[0]?.sessions_deleted, 0,
      'a new deletion generation must not inherit the previous generation session count');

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

    const reviewVendorData = randomUUID();
    const reviewInstructionId = `vow-account-erasure:${reviewVendorData}:g1`;
    await client.query(
      `INSERT INTO identity_verification_erasure_jobs (vendor_data, instruction_id)
       VALUES ($1, $2)`,
      [reviewVendorData, reviewInstructionId]
    );
    await client.query(
      `UPDATE identity_verification_erasure_jobs
          SET status = 'review', last_error_code = 'didit_erasure_regulatory_hold'
        WHERE vendor_data = $1`,
      [reviewVendorData]
    );
    const reviewJob = await client.query(
      `SELECT vendor_data FROM identity_verification_erasure_jobs
        WHERE instruction_id = $1`,
      [reviewInstructionId]
    );
    assert.equal(reviewJob.rowCount, 1);
    await client.query('SAVEPOINT didit_review_requires_audit');
    await assert.rejects(
      client.query(
        `UPDATE identity_verification_erasure_jobs
            SET status = 'queued', attempts = 0, completed_at = NULL,
                last_error_code = NULL
          WHERE vendor_data = $1`,
        [reviewVendorData]
      ),
      error => error.code === '42501'
    );
    await client.query('ROLLBACK TO SAVEPOINT didit_review_requires_audit');
    await client.query('RELEASE SAVEPOINT didit_review_requires_audit');

    const ambiguousVendorData = randomUUID();
    const ambiguousReservationId = randomUUID();
    const ambiguousInstruction = `vow-account-erasure:${ambiguousVendorData}:g1`;
    await client.query(
      'INSERT INTO users (id, email, status) VALUES ($1, $2, \'active\')',
      [ambiguousVendorData, `didit-ambiguous-${ambiguousVendorData}@example.invalid`]
    );
    await client.query(
      'INSERT INTO identity_verification_erasure_jobs (vendor_data, instruction_id) VALUES ($1, $2)',
      [ambiguousVendorData, ambiguousInstruction]
    );
    await client.query(
      `INSERT INTO identity_verification_session_reservations
         (id, user_id, environment, status, created_at)
       VALUES ($1, $2, 'sandbox', 'reserved', statement_timestamp() - INTERVAL '61 seconds')`,
      [ambiguousReservationId, ambiguousVendorData]
    );
    await client.query(
      `UPDATE identity_verification_erasure_jobs
          SET status = 'processing', attempts = 1, lease_token = $2,
              lease_expires_at = statement_timestamp() + INTERVAL '1 minute'
        WHERE vendor_data = $1`,
      [ambiguousVendorData, randomUUID()]
    );
    await client.query(
      `INSERT INTO identity_verification_erasure_user_receipts
         (vendor_data, attempt, instruction_id, deletion_generation, provider_deleted_count)
       VALUES ($1, 1, $2, 1, 0)`,
      [ambiguousVendorData, ambiguousInstruction]
    );
    await client.query('SAVEPOINT didit_ambiguous_reservation_blocks_completion');
    await assert.rejects(
      client.query(
        `UPDATE identity_verification_erasure_jobs
            SET status = 'completed', lease_token = NULL, lease_expires_at = NULL,
                completed_at = statement_timestamp()
          WHERE vendor_data = $1`,
        [ambiguousVendorData]
      ),
      error => error.code === '55000'
    );
    await client.query('ROLLBACK TO SAVEPOINT didit_ambiguous_reservation_blocks_completion');
    await client.query('RELEASE SAVEPOINT didit_ambiguous_reservation_blocks_completion');
    await client.query(
      `UPDATE identity_verification_erasure_jobs
          SET status = 'review', lease_token = NULL, lease_expires_at = NULL,
              sessions_deleted = 5,
              last_error_code = 'didit_session_creation_reservation_ambiguous'
        WHERE vendor_data = $1`,
      [ambiguousVendorData]
    );
    await client.query(
      `INSERT INTO privacy_recovery_operator_requeue_audit
         (target_type, target_id, from_status, to_status, from_attempts, to_attempts,
          actor, ticket_ref, reason)
       VALUES ('didit_reservation', $1, 'reserved', 'reconciled', 0, 0,
               session_user, 'PRIV-5678', 'Provider confirmed the pending create request settled')`,
      [ambiguousReservationId]
    );
    await client.query(
      `UPDATE identity_verification_session_reservations
          SET status = 'reconciled', resolved_at = statement_timestamp()
        WHERE id = $1`,
      [ambiguousReservationId]
    );
    await client.query(
      `INSERT INTO privacy_recovery_operator_requeue_audit
         (target_type, target_id, from_status, to_status, from_attempts, to_attempts,
          from_generation, to_generation, actor, ticket_ref, reason)
       VALUES ('didit_erasure', $1, 'review', 'queued', 1, 1, 1, 2,
               session_user, 'PRIV-5678', 'Provider confirmed the pending create request settled')`,
      [ambiguousVendorData]
    );
    await client.query(
      `UPDATE identity_verification_erasure_jobs
          SET status = 'queued',
              instruction_id = $2,
              deletion_generation = 2,
              next_attempt_at = statement_timestamp(),
              completed_at = NULL,
              sessions_deleted = 0,
              last_error_code = NULL,
              updated_at = statement_timestamp()
        WHERE vendor_data = $1`,
      [ambiguousVendorData, `vow-account-erasure:${ambiguousVendorData}:g2`]
    );
    const reconciledJob = await client.query(
      `SELECT status, deletion_generation, instruction_id, sessions_deleted
         FROM identity_verification_erasure_jobs WHERE vendor_data = $1`,
      [ambiguousVendorData]
    );
    assert.deepEqual(reconciledJob.rows[0], {
      status: 'queued',
      deletion_generation: 2,
      instruction_id: `vow-account-erasure:${ambiguousVendorData}:g2`,
      sessions_deleted: 0
    });

    const knownCreatedSessionId = randomUUID();
    const generationTwoInstruction = `vow-account-erasure:${ambiguousVendorData}:g2`;
    const knownCreatedReservationId = randomUUID();
    await client.query(
      `INSERT INTO identity_verification_session_reservations
         (id, user_id, environment, status)
       VALUES ($1, $2, 'sandbox', 'reserved')`,
      [knownCreatedReservationId, ambiguousVendorData]
    );
    await client.query(
      `UPDATE identity_verification_session_reservations
          SET status = 'created', provider_session_id = $2,
              provider_confirmed_at = statement_timestamp()
        WHERE id = $1`,
      [knownCreatedReservationId, knownCreatedSessionId]
    );
    await client.query(
      `UPDATE identity_verification_erasure_jobs
          SET status = 'processing', attempts = 2, lease_token = $2,
              lease_expires_at = statement_timestamp() + INTERVAL '1 minute'
        WHERE vendor_data = $1`,
      [ambiguousVendorData, randomUUID()]
    );
    await client.query(
      `INSERT INTO identity_verification_erasure_user_receipts
         (vendor_data, attempt, instruction_id, deletion_generation, provider_deleted_count)
       VALUES ($1, 2, $2, 2, 0)`,
      [ambiguousVendorData, generationTwoInstruction]
    );
    await client.query('SAVEPOINT didit_known_session_requires_receipt');
    await assert.rejects(
      client.query(
        `UPDATE identity_verification_erasure_jobs
            SET status = 'completed', lease_token = NULL, lease_expires_at = NULL,
                completed_at = statement_timestamp(), sessions_deleted = 0
          WHERE vendor_data = $1`,
        [ambiguousVendorData]
      ),
      error => error.code === '55000'
    );
    await client.query('ROLLBACK TO SAVEPOINT didit_known_session_requires_receipt');
    await client.query('RELEASE SAVEPOINT didit_known_session_requires_receipt');
    await client.query(
      `INSERT INTO identity_verification_erasure_session_receipts
         (vendor_data, session_id, instruction_id, deletion_generation, status)
       VALUES ($1, $2, $3, 2, 'requested')`,
      [ambiguousVendorData, knownCreatedSessionId, generationTwoInstruction]
    );
    await client.query(
      `UPDATE identity_verification_erasure_session_receipts
          SET status = 'provider_accepted', provider_response_received = TRUE,
              face_retention_outcome = 'deleted',
              biometric_template_uuid_is_null = TRUE,
              biometric_template_expires_at_is_null = TRUE,
              deleted_child_verifications = 0
        WHERE vendor_data = $1 AND deletion_generation = 2 AND session_id = $2`,
      [ambiguousVendorData, knownCreatedSessionId]
    );
    await client.query(
      `UPDATE identity_verification_erasure_session_receipts
          SET status = 'absence_verified', absence_verified_at = statement_timestamp()
        WHERE vendor_data = $1 AND deletion_generation = 2 AND session_id = $2`,
      [ambiguousVendorData, knownCreatedSessionId]
    );
    const historicallyVerifiedSessionId = randomUUID();
    const historicallyVerifiedReservationId = randomUUID();
    await client.query(
      `INSERT INTO identity_verification_session_reservations
         (id, user_id, environment, status)
       VALUES ($1, $2, 'sandbox', 'reserved')`,
      [historicallyVerifiedReservationId, ambiguousVendorData]
    );
    await client.query(
      `UPDATE identity_verification_session_reservations
          SET status = 'created', provider_session_id = $2,
              provider_confirmed_at = statement_timestamp()
        WHERE id = $1`,
      [historicallyVerifiedReservationId, historicallyVerifiedSessionId]
    );
    await client.query(
      `INSERT INTO identity_verification_erasure_session_receipts
         (vendor_data, session_id, instruction_id, deletion_generation, status,
          provider_response_received, face_retention_outcome,
          biometric_template_uuid_is_null, biometric_template_expires_at_is_null,
          deleted_child_verifications, absence_verified_at)
       VALUES ($1, $2, $3, 1, 'absence_verified', TRUE, 'deleted', TRUE, TRUE, 0,
               statement_timestamp())`,
      [ambiguousVendorData, historicallyVerifiedSessionId,
        `vow-account-erasure:${ambiguousVendorData}:g1`]
    );
    await client.query(
      `UPDATE identity_verification_erasure_jobs
          SET status = 'completed', lease_token = NULL, lease_expires_at = NULL,
              completed_at = statement_timestamp(), sessions_deleted = 1
        WHERE vendor_data = $1`,
      [ambiguousVendorData]
    );

    const operatorFunction = await client.query(
      `SELECT to_regprocedure('public.requeue_identity_verification_erasure_job(uuid,text,text)') IS NOT NULL AS exists,
              has_function_privilege('vow_app_runtime',
                'public.requeue_identity_verification_erasure_job(uuid,text,text)', 'EXECUTE') AS runtime_can_execute`
    );
    assert.equal(operatorFunction.rows[0]?.exists, true);
    assert.equal(operatorFunction.rows[0]?.runtime_can_execute, false);

    const workerBoundary = await client.query(
      `SELECT
         has_table_privilege('vow_app_runtime', 'public.identity_verification_erasure_jobs', 'INSERT') AS api_can_enqueue,
         has_table_privilege('vow_app_runtime', 'public.identity_verification_erasure_jobs', 'UPDATE') AS api_can_complete,
         has_table_privilege('vow_app_runtime', 'public.identity_verification_erasure_jobs', 'DELETE') AS api_can_delete_job,
         has_function_privilege('vow_app_runtime', 'public.reopen_identity_verification_erasure_job_for_late_session(uuid)', 'EXECUTE') AS api_can_reopen_late_session,
         has_column_privilege('vow_app_runtime', 'public.identity_verification_erasure_jobs', 'status', 'UPDATE') AS api_can_directly_update_status,
         has_column_privilege('vow_app_runtime', 'public.identity_verification_erasure_jobs', 'deletion_generation', 'UPDATE') AS api_can_advance_generation,
         has_column_privilege('vow_app_runtime', 'public.identity_verification_erasure_jobs', 'instruction_id', 'UPDATE') AS api_can_advance_instruction_id,
         has_column_privilege('vow_app_runtime', 'public.identity_verification_erasure_jobs', 'attempts', 'UPDATE') AS api_can_rewrite_attempts,
         has_table_privilege('vow_didit_erasure_worker', 'public.identity_verification_erasure_jobs', 'UPDATE') AS worker_can_advance,
         has_table_privilege('vow_app_runtime', 'public.identity_verification_erasure_session_receipts', 'INSERT') AS api_can_forge_session_receipt,
         has_table_privilege('vow_didit_erasure_worker', 'public.identity_verification_erasure_session_receipts', 'INSERT') AS worker_can_record_session_receipt,
         has_table_privilege('vow_didit_erasure_worker', 'public.didit_erasure_reservation_gate', 'SELECT') AS worker_can_check_inflight_reservations,
         has_table_privilege('vow_app_runtime', 'public.didit_erasure_reservation_gate', 'SELECT') AS api_can_read_reservation_gate,
         has_table_privilege('vow_didit_erasure_worker', 'public.didit_erasure_created_session_locators', 'SELECT') AS worker_can_read_created_session_locators,
         has_table_privilege('vow_app_runtime', 'public.didit_erasure_created_session_locators', 'SELECT') AS api_can_read_created_session_locators,
         has_table_privilege('vow_didit_erasure_worker', 'public.identity_verification_session_reservations', 'SELECT') AS worker_can_read_raw_reservations,
         has_table_privilege('vow_app_runtime', 'public.identity_verification_session_reservations', 'DELETE') AS api_can_delete_reservations,
         has_function_privilege('vow_app_runtime', 'public.reconcile_didit_session_creation_reservations(uuid,text,text)', 'EXECUTE') AS api_can_reconcile_reservations,
         has_function_privilege('vow_privacy_recovery_operator', 'public.reconcile_didit_session_creation_reservations(uuid,text,text)', 'EXECUTE') AS operator_can_reconcile_reservations`
    );
    assert.equal(workerBoundary.rows[0]?.api_can_enqueue, true);
    assert.equal(workerBoundary.rows[0]?.api_can_complete, false);
    assert.equal(workerBoundary.rows[0]?.api_can_delete_job, false);
    assert.equal(workerBoundary.rows[0]?.api_can_reopen_late_session, true);
    assert.equal(workerBoundary.rows[0]?.api_can_directly_update_status, false);
    assert.equal(workerBoundary.rows[0]?.api_can_advance_generation, false);
    assert.equal(workerBoundary.rows[0]?.api_can_advance_instruction_id, false);
    assert.equal(workerBoundary.rows[0]?.api_can_rewrite_attempts, false);
    assert.equal(workerBoundary.rows[0]?.worker_can_advance, true);
    assert.equal(workerBoundary.rows[0]?.api_can_forge_session_receipt, false);
    assert.equal(workerBoundary.rows[0]?.worker_can_record_session_receipt, true);
    assert.equal(workerBoundary.rows[0]?.worker_can_check_inflight_reservations, true);
    assert.equal(workerBoundary.rows[0]?.api_can_read_reservation_gate, false);
    assert.equal(workerBoundary.rows[0]?.worker_can_read_created_session_locators, true);
    assert.equal(workerBoundary.rows[0]?.api_can_read_created_session_locators, false);
    assert.equal(workerBoundary.rows[0]?.worker_can_read_raw_reservations, false);
    assert.equal(workerBoundary.rows[0]?.api_can_delete_reservations, false);
    assert.equal(workerBoundary.rows[0]?.api_can_reconcile_reservations, false);
    assert.equal(workerBoundary.rows[0]?.operator_can_reconcile_reservations, true);

    const receipt = await client.query(
      `SELECT status, provider_response_received, biometric_template_uuid_is_null, biometric_template_expires_at_is_null, absence_verified_at
         FROM identity_verification_erasure_session_receipts
        WHERE vendor_data = $1 AND session_id = $2`,
      [vendorData, sessionId]
    );
    assert.equal(receipt.rows[0]?.status, 'absence_verified');
    assert.equal(receipt.rows[0]?.provider_response_received, true);
    assert.equal(receipt.rows[0]?.biometric_template_uuid_is_null, true);
    assert.equal(receipt.rows[0]?.biometric_template_expires_at_is_null, true);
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
