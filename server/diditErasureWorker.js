import { randomUUID } from 'node:crypto';
import {
  listDiditSessionsForErasure,
  deleteDiditSessionForErasure,
  deleteDiditUserForErasure
} from './diditErasure.js';

export const DIDIT_ERASURE_LEASE_MS = 300_000;
export const DIDIT_ERASURE_BACKOFF_CAP_ATTEMPT = 20;
export const DIDIT_ERASURE_SESSION_BATCH_SIZE = 5;
export const DIDIT_ERASURE_CREATE_RESERVATION_GRACE_MS = 60_000;

export function diditErasureRetryDelayMs(attempt) {
  if (!Number.isSafeInteger(attempt) || attempt < 1 || attempt > DIDIT_ERASURE_BACKOFF_CAP_ATTEMPT) {
    throw new RangeError('Didit erasure attempt is outside the supported range');
  }
  return Math.min(60 * 60_000, 30_000 * (2 ** Math.min(attempt - 1, 7)));
}

function safeErrorCode(error) {
  const code = typeof error?.code === 'string' ? error.code : error?.message;
  return typeof code === 'string' && /^[a-z0-9_]{1,96}$/.test(code)
    ? code
    : 'didit_erasure_provider_operation_failed';
}

async function claimDiditErasureJob(pool, leaseMs) {
  const leaseToken = randomUUID();
  const result = await pool.query(
    `WITH candidate AS (
       SELECT vendor_data
         FROM identity_verification_erasure_jobs
        WHERE (
          (status = 'queued' AND next_attempt_at <= statement_timestamp())
          OR (status = 'processing' AND lease_expires_at <= statement_timestamp())
        )
        ORDER BY next_attempt_at, created_at, vendor_data
        LIMIT 1
        FOR UPDATE SKIP LOCKED
     )
     UPDATE identity_verification_erasure_jobs AS job
        SET status = 'processing',
            attempts = job.attempts + 1,
            lease_token = $1,
            lease_expires_at = statement_timestamp() + ($2::int * INTERVAL '1 millisecond'),
            updated_at = statement_timestamp(),
            last_error_code = NULL
       FROM candidate
      WHERE job.vendor_data = candidate.vendor_data
     RETURNING job.vendor_data, job.instruction_id, job.attempts, job.deletion_generation, job.lease_token`,
    [leaseToken, leaseMs]
  );
  return result.rows[0] || null;
}

async function updateJob(pool, job, sql, values = []) {
  const result = await pool.query(sql, [job.vendor_data, job.lease_token, ...values]);
  return result.rowCount === 1;
}

async function deleteAndRecordDiditSession(pool, job, sessionId, { env, fetchImpl }) {
  const prior = await pool.query(
    `SELECT status, provider_response_received, face_retention_outcome,
            biometric_template_uuid_is_null, biometric_template_expires_at_is_null,
            deleted_child_verifications
       FROM identity_verification_erasure_session_receipts
      WHERE vendor_data = $1 AND deletion_generation = $2 AND session_id = $3
        AND instruction_id = $4`,
    [job.vendor_data, job.deletion_generation, sessionId, job.instruction_id]
  );
  const storedReceipt = prior.rows[0];
  if (!storedReceipt) {
    throw Object.assign(new Error('didit_erasure_session_receipt_missing'), {
      code: 'didit_erasure_session_receipt_missing',
      requiresReview: true
    });
  }
  if (storedReceipt.provider_response_received === true) {
    if (storedReceipt.status === 'provider_accepted' &&
        ['deleted', 'none', 'ineligible_no_vendor_user'].includes(storedReceipt.face_retention_outcome) &&
        storedReceipt.biometric_template_uuid_is_null === true &&
        storedReceipt.biometric_template_expires_at_is_null === true) {
      // The provider response is already durably recorded. Do not issue a
      // second DELETE merely because its list endpoint is temporarily stale.
      return;
    }
    throw Object.assign(new Error('didit_erasure_session_receipt_state_invalid'), {
      code: 'didit_erasure_session_receipt_state_invalid',
      requiresReview: true
    });
  }
  const historicalReceipt = await pool.query(
    `SELECT deletion_generation, status, provider_response_received, face_retention_outcome,
            biometric_template_uuid_is_null, biometric_template_expires_at_is_null,
            deleted_child_verifications
       FROM identity_verification_erasure_session_receipts
      WHERE vendor_data = $1 AND session_id = $2 AND deletion_generation <> $3
      ORDER BY deletion_generation DESC
      LIMIT 1`,
    [job.vendor_data, sessionId, job.deletion_generation]
  );
  const historical = historicalReceipt.rows[0];
  if (historical?.status === 'absence_verified') {
    throw Object.assign(new Error('didit_erasure_session_reappeared_after_absence_verification'), {
      code: 'didit_erasure_session_reappeared_after_absence_verification',
      requiresReview: true
    });
  }
  if (historical?.status === 'provider_accepted' &&
      historical.provider_response_received === true &&
      ['deleted', 'none', 'ineligible_no_vendor_user'].includes(historical.face_retention_outcome) &&
      historical.biometric_template_uuid_is_null === true &&
      historical.biometric_template_expires_at_is_null === true &&
      Number.isInteger(historical.deleted_child_verifications)) {
    const carried = await pool.query(
      `UPDATE identity_verification_erasure_session_receipts
          SET status = 'provider_accepted',
              provider_response_received = TRUE,
              face_retention_outcome = $4,
              biometric_template_uuid_is_null = $5,
              biometric_template_expires_at_is_null = $6,
              deleted_child_verifications = $7
        WHERE vendor_data = $1 AND deletion_generation = $2 AND session_id = $3
          AND status = 'requested' AND provider_response_received = FALSE`,
      [job.vendor_data, job.deletion_generation, sessionId, historical.face_retention_outcome,
        historical.biometric_template_uuid_is_null, historical.biometric_template_expires_at_is_null,
        historical.deleted_child_verifications]
    );
    if (carried.rowCount !== 1) throw new Error('didit_erasure_historical_receipt_carry_forward_conflict');
    // Reuse the durable provider acceptance, then independently verify absence
    // against the provider list for this generation without a duplicate DELETE.
    return;
  }
  const receipt = await deleteDiditSessionForErasure({
    sessionId,
    instructionId: job.instruction_id,
    idempotencyKey: `${job.instruction_id}:generation:${job.deletion_generation}:session:${sessionId}`,
    env,
    fetchImpl
  });
  if (receipt.alreadyAbsent === true) {
    throw Object.assign(new Error('didit_erasure_session_absent_without_template_receipt'), {
      code: 'didit_erasure_session_absent_without_template_receipt',
      requiresReview: true
    });
  }
  if (!['deleted', 'none', 'ineligible_no_vendor_user'].includes(receipt.faceRetentionOutcome) ||
      receipt.biometricTemplateUuidIsNull !== true ||
      receipt.biometricTemplateExpiresAtIsNull !== true) {
    throw Object.assign(new Error('didit_erasure_template_retention_unconfirmed'), {
      code: 'didit_erasure_template_retention_unconfirmed',
      requiresReview: true
    });
  }
  const stored = await pool.query(
    `UPDATE identity_verification_erasure_session_receipts
        SET status = 'provider_accepted',
            provider_response_received = TRUE,
            face_retention_outcome = $4,
            biometric_template_uuid_is_null = $5,
            biometric_template_expires_at_is_null = $6,
            deleted_child_verifications = $7
      WHERE vendor_data = $1 AND deletion_generation = $2 AND session_id = $3
        AND status = 'requested' AND provider_response_received = FALSE`,
    [job.vendor_data, job.deletion_generation, sessionId, receipt.faceRetentionOutcome,
      receipt.biometricTemplateUuidIsNull, receipt.biometricTemplateExpiresAtIsNull,
      receipt.deletedChildVerifications ?? 0]
  );
  if (stored.rowCount !== 1) {
    const existing = await pool.query(
      `SELECT status, provider_response_received
         FROM identity_verification_erasure_session_receipts
        WHERE vendor_data = $1 AND deletion_generation = $2 AND session_id = $3`,
      [job.vendor_data, job.deletion_generation, sessionId]
    );
    if (existing.rows[0]?.provider_response_received !== true) {
      throw new Error('didit_erasure_session_receipt_persistence_conflict');
    }
  }
}

async function processClaimedJob(pool, job, {
  env = process.env,
  fetchImpl = globalThis.fetch,
  sessionBatchSize = DIDIT_ERASURE_SESSION_BATCH_SIZE
} = {}) {
  const client = await pool.connect();
  let lockAcquired = false;
  let discardClient = false;
  const lockKey = `gift-safety-user:${job.vendor_data}`;
  try {
    lockAcquired = true; // acquisition may succeed even if its acknowledgement is lost.
    try {
      await client.query('SELECT pg_advisory_lock(hashtext($1))', [lockKey]);
    } catch (error) {
      // A failed lock acknowledgement leaves the session lock outcome unknown.
      // Discarding the connection guarantees PostgreSQL releases any acquired lock.
      discardClient = true;
      throw error;
    }
    const current = await client.query(
      `SELECT 1 FROM identity_verification_erasure_jobs
        WHERE vendor_data = $1 AND status = 'processing' AND lease_token = $2
          AND lease_expires_at > statement_timestamp()`,
      [job.vendor_data, job.lease_token]
    );
    if (!current.rowCount) return 'lease_lost';

    // A create request runs outside the DB transaction. Fresh reservations
    // get a short grace period; an older unresolved reservation is not proof
    // that Didit failed to create a session. Stop in operator review rather
    // than deleting the remote User and falsely completing this erasure saga.
    const pendingReservations = await client.query(
      `SELECT COUNT(*)::int AS pending_count,
              COALESCE(bool_or(
                created_at > statement_timestamp() - ($2::int * INTERVAL '1 millisecond')
              ), FALSE) AS has_recent_pending
         FROM didit_erasure_reservation_gate
        WHERE user_id = $1`,
      [job.vendor_data, DIDIT_ERASURE_CREATE_RESERVATION_GRACE_MS]
    );
    if (Number(pendingReservations.rows[0]?.pending_count || 0) > 0) {
      const hasRecentPending = pendingReservations.rows[0]?.has_recent_pending === true;
      const deferred = await updateJob(pool, job,
        `UPDATE identity_verification_erasure_jobs
            SET status = $3, lease_token = NULL, lease_expires_at = NULL,
                next_attempt_at = CASE WHEN $4::boolean
                  THEN statement_timestamp() + INTERVAL '15 seconds'
                  ELSE statement_timestamp() END,
                last_error_code = CASE WHEN $4::boolean
                  THEN NULL ELSE 'didit_session_creation_reservation_ambiguous' END,
                updated_at = statement_timestamp()
          WHERE vendor_data = $1 AND status = 'processing' AND lease_token = $2`,
        [hasRecentPending ? 'queued' : 'review', hasRecentPending]);
      if (!deferred) return 'lease_lost';
      return hasRecentPending ? 'continued' : 'review';
    }

    // Retry any session deletion whose provider response was lost before
    // its receipt was committed. Reuse the exact idempotency key so Didit can
    // replay the original no-template-retained response.
    const outstanding = await pool.query(
      `SELECT session_id
         FROM identity_verification_erasure_session_receipts
        WHERE vendor_data = $1 AND instruction_id = $2 AND deletion_generation = $3
          AND status = 'requested' AND provider_response_received = FALSE
        ORDER BY created_at, session_id
        LIMIT $4`,
      [job.vendor_data, job.instruction_id, job.deletion_generation, sessionBatchSize + 1]
    );
    const outstandingMore = outstanding.rows.length > sessionBatchSize;
    const retriedSessionIds = new Set();
    for (const row of outstanding.rows.slice(0, sessionBatchSize)) {
      await deleteAndRecordDiditSession(pool, job, row.session_id, { env, fetchImpl });
      retriedSessionIds.add(row.session_id);
    }
    if (outstandingMore) {
      const stored = await updateJob(pool, job,
        `UPDATE identity_verification_erasure_jobs
            SET status = 'queued', lease_token = NULL, lease_expires_at = NULL,
                next_attempt_at = statement_timestamp(),
                sessions_deleted = (
                  SELECT COUNT(*)::int
                    FROM identity_verification_erasure_session_receipts receipt
                   WHERE receipt.vendor_data = $1
                     AND receipt.instruction_id = $3
                     AND receipt.deletion_generation = $4
                     AND receipt.provider_response_received = TRUE
                ),
                updated_at = statement_timestamp()
          WHERE vendor_data = $1 AND status = 'processing' AND lease_token = $2`,
        [job.instruction_id, job.deletion_generation]);
      return stored ? 'continued' : 'lease_lost';
    }

    const sessions = await listDiditSessionsForErasure({
      vendorData: job.vendor_data, env, fetchImpl
    });
    const createdLocators = await pool.query(
      `SELECT locator.provider_session_id
         FROM didit_erasure_created_session_locators locator
        WHERE locator.user_id = $1
          AND NOT EXISTS (
            SELECT 1 FROM identity_verification_erasure_session_receipts receipt
             WHERE receipt.vendor_data = $1
               AND receipt.session_id = locator.provider_session_id
               AND receipt.status = 'absence_verified'
          )
        ORDER BY locator.provider_session_id`,
      [job.vendor_data]
    );
    const sessionIds = [...new Set([
      ...sessions,
      ...createdLocators.rows.map(row => row.provider_session_id).filter(Boolean)
    ])].sort();
    for (const sessionId of sessionIds.slice(0, sessionBatchSize)) {
      if (retriedSessionIds.has(sessionId)) continue;
      await pool.query(
        `INSERT INTO identity_verification_erasure_session_receipts
           (vendor_data, session_id, instruction_id, deletion_generation, status)
         VALUES ($1, $2, $3, $4, 'requested')
         ON CONFLICT (vendor_data, deletion_generation, session_id) DO NOTHING`,
        [job.vendor_data, sessionId, job.instruction_id, job.deletion_generation]
      );
      await deleteAndRecordDiditSession(pool, job, sessionId, { env, fetchImpl });
    }

    const providerRemaining = await listDiditSessionsForErasure({
      vendorData: job.vendor_data, env, fetchImpl
    });
    await pool.query(
      `UPDATE identity_verification_erasure_session_receipts
          SET status = 'absence_verified', absence_verified_at = statement_timestamp()
        WHERE vendor_data = $1 AND instruction_id = $2 AND deletion_generation = $3
          AND status <> 'absence_verified'
          AND provider_response_received = TRUE
          AND NOT (session_id = ANY($4::uuid[]))`,
      [job.vendor_data, job.instruction_id, job.deletion_generation, providerRemaining]
    );
    const remainingLocators = await pool.query(
      `SELECT locator.provider_session_id
         FROM didit_erasure_created_session_locators locator
        WHERE locator.user_id = $1
          AND NOT EXISTS (
            SELECT 1 FROM identity_verification_erasure_session_receipts receipt
             WHERE receipt.vendor_data = $1
               AND receipt.session_id = locator.provider_session_id
               AND receipt.status = 'absence_verified'
          )
        ORDER BY locator.provider_session_id`,
      [job.vendor_data]
    );
    const remaining = [...new Set([
      ...providerRemaining,
      ...remainingLocators.rows.map(row => row.provider_session_id)
    ])].sort();
    if (remaining.length) {
      const stored = await updateJob(pool, job,
        `UPDATE identity_verification_erasure_jobs
            SET status = 'queued', lease_token = NULL, lease_expires_at = NULL,
                next_attempt_at = statement_timestamp(),
                sessions_deleted = (
                  SELECT COUNT(*)::int
                    FROM identity_verification_erasure_session_receipts receipt
                   WHERE receipt.vendor_data = $1
                     AND receipt.instruction_id = $3
                     AND receipt.deletion_generation = $4
                     AND receipt.provider_response_received = TRUE
                ),
                updated_at = statement_timestamp()
          WHERE vendor_data = $1 AND status = 'processing' AND lease_token = $2`,
        [job.instruction_id, job.deletion_generation]);
      return stored ? 'continued' : 'lease_lost';
    }

    const unverifiedReceipts = await pool.query(
      `SELECT EXISTS (
         SELECT 1 FROM identity_verification_erasure_session_receipts
          WHERE vendor_data = $1 AND instruction_id = $2 AND deletion_generation = $3
            AND status <> 'absence_verified'
       ) AS pending`,
      [job.vendor_data, job.instruction_id, job.deletion_generation]
    );
    if (unverifiedReceipts.rows[0]?.pending === true) {
      throw Object.assign(new Error('didit_erasure_session_template_receipt_missing'), {
        code: 'didit_erasure_session_template_receipt_missing',
        requiresReview: true
      });
    }

    const userDeletion = await deleteDiditUserForErasure({
      vendorData: job.vendor_data,
      idempotencyKey: `${job.instruction_id}:generation:${job.deletion_generation}:user`,
      env,
      fetchImpl
    });
    await pool.query(
      `INSERT INTO identity_verification_erasure_user_receipts
         (vendor_data, attempt, instruction_id, deletion_generation, provider_deleted_count)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (vendor_data, attempt) DO NOTHING`,
      [job.vendor_data, job.attempts, job.instruction_id, job.deletion_generation, userDeletion.deleted]
    );

    // Re-list after the User deletion call. A late in-flight session creation
    // is caught by the shared account advisory lock and will reopen this job.
    const afterUserDelete = await listDiditSessionsForErasure({
      vendorData: job.vendor_data, env, fetchImpl
    });
    if (afterUserDelete.length) {
      throw Object.assign(new Error('didit_erasure_sessions_reappeared'), {
        code: 'didit_erasure_sessions_reappeared'
      });
    }

    const completed = await updateJob(pool, job,
      `UPDATE identity_verification_erasure_jobs
          SET status = 'completed', lease_token = NULL, lease_expires_at = NULL,
              next_attempt_at = statement_timestamp(), completed_at = statement_timestamp(),
              sessions_deleted = (
                SELECT COUNT(*)::int
                  FROM identity_verification_erasure_session_receipts receipt
                 WHERE receipt.vendor_data = $1
                   AND receipt.instruction_id = $3
                   AND receipt.deletion_generation = $4
                   AND receipt.provider_response_received = TRUE
              ),
              last_error_code = NULL, updated_at = statement_timestamp()
        WHERE vendor_data = $1 AND status = 'processing' AND lease_token = $2`,
      [job.instruction_id, job.deletion_generation]);
    return completed ? 'completed' : 'lease_lost';
  } catch (error) {
    const attempts = Number(job.attempts) || 1;
    const needsReview = error?.requiresReview === true ||
      (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 &&
        error.status !== 408 && error.status !== 429);
    const delay = diditErasureRetryDelayMs(Math.min(attempts, DIDIT_ERASURE_BACKOFF_CAP_ATTEMPT));
    const code = safeErrorCode(error);
    try {
      await updateJob(pool, job,
        `UPDATE identity_verification_erasure_jobs
            SET status = $3, lease_token = NULL, lease_expires_at = NULL,
                next_attempt_at = statement_timestamp() + ($4::int * INTERVAL '1 millisecond'),
                last_error_code = $5, updated_at = statement_timestamp()
          WHERE vendor_data = $1 AND status = 'processing' AND lease_token = $2`,
        [needsReview ? 'review' : 'queued', delay, code]);
    } catch {
      // Leave the lease to expire if the failure receipt cannot be persisted.
    }
    return needsReview ? 'review' : 'deferred';
  } finally {
    if (lockAcquired) {
      try {
        await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey]);
      } catch {
        discardClient = true;
      }
    }
    client.release(discardClient ? new Error('didit_erasure_worker_lock_release_failed') : undefined);
  }
}

/**
 * Durable, idempotent Didit erasure. It never deletes local account pointers;
 * account deletion retries only after this job reaches completed.
 */
export async function processDiditErasureJobs({
  pool,
  limit = 10,
  leaseMs = DIDIT_ERASURE_LEASE_MS,
  sessionBatchSize = DIDIT_ERASURE_SESSION_BATCH_SIZE,
  env = process.env,
  fetchImpl = globalThis.fetch
} = {}) {
  if (!pool || typeof pool.query !== 'function' || typeof pool.connect !== 'function' ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(leaseMs) || leaseMs < 60_000 || leaseMs > 15 * 60_000 ||
      !Number.isSafeInteger(sessionBatchSize) || sessionBatchSize < 1 || sessionBatchSize > 25) {
    throw new TypeError('Didit erasure worker options are invalid');
  }
  const summary = { claimed: 0, completed: 0, continued: 0, deferred: 0, review: 0, leaseLost: 0 };
  for (let index = 0; index < limit; index += 1) {
    const job = await claimDiditErasureJob(pool, leaseMs);
    if (!job) break;
    summary.claimed += 1;
    const outcome = await processClaimedJob(pool, job, { env, fetchImpl, sessionBatchSize });
    if (outcome === 'completed') summary.completed += 1;
    else if (outcome === 'continued') summary.continued += 1;
    else if (outcome === 'review') summary.review += 1;
    else if (outcome === 'lease_lost') summary.leaseLost += 1;
    else summary.deferred += 1;
  }
  return summary;
}
