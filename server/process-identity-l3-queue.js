import { assertPrivacyRecoveryAdmission } from './privacyRecoveryAdmissionGuard.js';
assertPrivacyRecoveryAdmission();
import 'dotenv/config';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import {
  IdentityL3MediaProcessingError,
  processIdentityL3Media
} from './identityL3MediaProcessing.js';
import { assertIdentityL3StorageReady, assertIdentityL3StorageRootReady, clearIdentityL3TemporaryFiles, deleteIdentityL3Object, openIdentityL3Stream, parseIdentityL3EncryptionKeyring, sweepIdentityL3OrphanObjects } from './identityL3Storage.js';

const { Pool } = pg;
export const IDENTITY_L3_WORKER_LEASE_MS = 180_000;
export const IDENTITY_L3_WORKER_HEARTBEAT_MS = 30_000;
export const IDENTITY_L3_WORKER_MAX_ATTEMPTS = 5;

const RETRYABLE_ERROR_CODES = new Set([
  'l3_media_scanner_unavailable',
  'l3_media_scanner_timeout',
  'l3_media_probe_unavailable',
  'l3_media_probe_timeout',
  'l3_media_probe_failed',
  'l3_media_scanner_rejected',
  'l3_media_processing_failed',
  'l3_storage_root_missing',
  'l3_storage_root_unsafe'
]);
const PERMANENT_ERROR_CODES = new Set([
  'l3_media_malware_detected',
  'l3_media_format_or_duration_invalid',
  'l3_media_format_or_codec_invalid',
  'l3_media_audio_codec_invalid',
  'l3_media_mime_type_invalid',
  'l3_media_probe_invalid',
  'l3_media_probe_output_too_large',
  'l3_media_too_large',
  'l3_media_empty',
  'l3_storage_authentication_failed',
  'l3_storage_object_invalid',
  'l3_storage_object_key_invalid'
]);

function safeErrorCode(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  return /^[a-z0-9_]{1,64}$/.test(code) ? code : 'l3_media_processing_failed';
}

export function identityL3RetryDelayMs(attempt) {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > IDENTITY_L3_WORKER_MAX_ATTEMPTS) {
    throw new RangeError('identity L3 processing attempt is outside the supported range');
  }
  return Math.min(60 * 60_000, 60_000 * (2 ** (attempt - 1)));
}

export function isPermanentIdentityL3ProcessingError(error) {
  const code = safeErrorCode(error);
  if (PERMANENT_ERROR_CODES.has(code)) return true;
  return !RETRYABLE_ERROR_CODES.has(code) &&
    error instanceof IdentityL3MediaProcessingError;
}

async function releaseAccountLock(client, userId) {
  await client.query('SELECT pg_advisory_unlock(hashtext($1))', [
    `gift-safety-user:${userId}`
  ]);
}

export async function purgeDeletedAccountL3SubmissionMetadata(client, submissionId, userId) {
  // Validate the deferred media-purge evidence while the completed job still
  // exists. Deleting the submission cascades that job, so waiting until COMMIT
  // would make the deferred trigger unable to verify the completed obligation.
  await client.query('SET CONSTRAINTS identity_l3_submission_requires_completed_purge_job IMMEDIATE');
  const result = await client.query(
    `DELETE FROM identity_l3_submissions AS s
     USING users AS u
     WHERE s.id = $1 AND s.user_id = $2
       AND u.id = s.user_id AND u.status = 'deleted'
       AND s.storage_object_key IS NULL
       AND s.media_purged_at IS NOT NULL
     RETURNING s.id`,
    [submissionId, userId]
  );
  return result.rowCount || 0;
}

async function beginWorkerTransaction(client) {
  try {
    await client.query('BEGIN');
  } catch (error) {
    error.discardClient = true;
    throw error;
  }
}


async function commitWorkerTransaction(client) {
  try {
    await client.query('COMMIT');
  } catch (error) {
    // COMMIT may have succeeded even when its acknowledgement was lost.
    // A later ROLLBACK cannot prove otherwise.
    error.discardClient = true;
    throw error;
  }
}

async function rollbackWorkerTransaction(client, error) {
  try {
    await client.query('ROLLBACK');
  } catch (rollbackError) {
    error.rollbackError = rollbackError;
    error.discardClient = true;
  }
}

/**
 * Claim one row using a fencing token. The session advisory lock is deliberately
 * held for the whole media-processing operation and is identical to the lock
 * used by account deletion and upload authorization.
 */
export async function claimIdentityL3Submission(pool, {
  leaseMs = IDENTITY_L3_WORKER_LEASE_MS
} = {}) {
  if (!Number.isInteger(leaseMs) || leaseMs < 30_000 || leaseMs > 10 * 60_000) {
    throw new RangeError('identity L3 worker lease must be between 30 seconds and 10 minutes');
  }
  const candidate = await pool.query(
    `SELECT id, user_id
     FROM identity_l3_submissions
     WHERE status IN ('uploaded', 'processing')
       AND (
         processing_attempts < $1
         OR (status = 'processing' AND processing_attempts >= $1
             AND processing_lease_expires_at <= statement_timestamp())
       )
       AND processing_next_attempt_at <= statement_timestamp()
       AND (processing_lease_expires_at IS NULL
            OR processing_lease_expires_at <= statement_timestamp())
     ORDER BY processing_next_attempt_at, uploaded_at, id
     LIMIT 1`,
    [IDENTITY_L3_WORKER_MAX_ATTEMPTS]
  );
  const selected = candidate.rows[0];
  if (!selected) return null;

  const client = await pool.connect();
  let lockAcquired = false;
  let transactionOpen = false;
  let discardConnection = false;
  try {
    const lockKey = `gift-safety-user:${selected.user_id}`;
    lockAcquired = true; // acquisition may succeed even if its acknowledgement is lost.
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [lockKey]);
    await beginWorkerTransaction(client);
    transactionOpen = true;

    const active = await client.query(
      "SELECT id FROM users WHERE id = $1 AND status = 'active' FOR SHARE",
      [selected.user_id]
    );
    if (!active.rowCount) {
      const rollbackError = new Error('identity_l3_worker_rollback_failed');
      await rollbackWorkerTransaction(client, rollbackError);
      if (rollbackError.discardClient) throw rollbackError;
      transactionOpen = false;
      await releaseAccountLock(client, selected.user_id);
      lockAcquired = false;
      client.release();
      return null;
    }

    const locked = await client.query(
      `SELECT id, user_id, status, storage_object_key, media_mime_type,
              processing_attempts, processing_lease_expires_at
       FROM identity_l3_submissions
       WHERE id = $1 AND user_id = $2
         AND status IN ('uploaded', 'processing')
         AND (
           processing_attempts < $3
           OR (status = 'processing' AND processing_attempts >= $3
               AND processing_lease_expires_at <= statement_timestamp())
         )
         AND processing_next_attempt_at <= statement_timestamp()
         AND (processing_lease_expires_at IS NULL
              OR processing_lease_expires_at <= statement_timestamp())
       FOR UPDATE SKIP LOCKED`,
      [selected.id, selected.user_id, IDENTITY_L3_WORKER_MAX_ATTEMPTS]
    );
    const row = locked.rows[0];
    if (!row || !row.storage_object_key || !row.media_mime_type) {
      const rollbackError = new Error('identity_l3_worker_rollback_failed');
      await rollbackWorkerTransaction(client, rollbackError);
      if (rollbackError.discardClient) throw rollbackError;
      transactionOpen = false;
      await releaseAccountLock(client, selected.user_id);
      lockAcquired = false;
      client.release();
      return null;
    }

    // A process can disappear during its final leased attempt. Once that lease
    // expires, do not leave the submission stuck in "processing" forever:
    // terminalize it so the normal guarded purge trigger can remove its media.
    if (row.status === 'processing' &&
        row.processing_attempts >= IDENTITY_L3_WORKER_MAX_ATTEMPTS) {
      await client.query(
        "SELECT set_config('app.identity_l3_actor_user_id', '', true), set_config('app.identity_l3_reason_code', 'media_processing_failed', true)"
      );
      const exhausted = await client.query(
        `UPDATE identity_l3_submissions
         SET status = 'failed',
             processing_lease_token = NULL,
             processing_lease_expires_at = NULL,
             processing_last_error_code = 'l3_processing_worker_lease_expired_max_attempts'
         WHERE id = $1 AND user_id = $2
           AND status = 'processing'
           AND processing_attempts >= $3
           AND processing_lease_expires_at <= statement_timestamp()
         RETURNING id`,
        [row.id, row.user_id, IDENTITY_L3_WORKER_MAX_ATTEMPTS]
      );
      if (!exhausted.rowCount) throw new Error('identity_l3_worker_lease_lost');
      await commitWorkerTransaction(client);
      transactionOpen = false;
      await releaseAccountLock(client, selected.user_id);
      lockAcquired = false;
      client.release();
      return null;
    }

    const leaseToken = randomUUID();
    await client.query(
      "SELECT set_config('app.identity_l3_actor_user_id', '', true), set_config('app.identity_l3_reason_code', 'media_processing_started', true)"
    );
    const claimed = await client.query(
      `UPDATE identity_l3_submissions
       SET status = 'processing',
           processing_attempts = processing_attempts + 1,
           processing_lease_token = $2,
           processing_lease_expires_at = statement_timestamp() + ($3::int * INTERVAL '1 millisecond'),
           processing_last_error_code = NULL
       WHERE id = $1
       RETURNING id, user_id, storage_object_key, media_mime_type,
                 processing_attempts, processing_lease_expires_at`,
      [row.id, leaseToken, leaseMs]
    );
    await commitWorkerTransaction(client);
    transactionOpen = false;
    return { client, row: claimed.rows[0], leaseToken, lockKey };
  } catch (error) {
    if (error?.discardClient) discardConnection = true;
    if (transactionOpen && !discardConnection) {
      if (!error?.discardClient) await rollbackWorkerTransaction(client, error);
      transactionOpen = false;
      if (error?.discardClient) discardConnection = true;
    }
    if (lockAcquired && !discardConnection) {
      try {
        await releaseAccountLock(client, selected.user_id);
        lockAcquired = false;
      } catch {
        discardConnection = true;
      }
    }
    client.release(discardConnection ? error : undefined);
    throw error;
  }
}

/**
 * Run the claimed job. A heartbeat extends the lease; completion is fenced by
 * the exact lease token, so an expired worker cannot overwrite a newer attempt.
 */
export async function processClaimedIdentityL3Submission(pool, claim, {
  storageRoot = process.env.IDENTITY_L3_STORAGE_DIR,
  tempRoot = process.env.IDENTITY_L3_TEMP_DIR,
  encryptionKey = null,
  leaseMs = IDENTITY_L3_WORKER_LEASE_MS,
  heartbeatMs = IDENTITY_L3_WORKER_HEARTBEAT_MS,
  processMedia = processIdentityL3Media
} = {}) {
  const { client, row, leaseToken } = claim;
  if (!storageRoot || !tempRoot) {
    throw new Error('identity_l3_worker_storage_not_configured');
  }
  const parsedKey = encryptionKey === null || encryptionKey === undefined
    ? parseIdentityL3EncryptionKeyring()
    : typeof encryptionKey === 'string'
      ? parseIdentityL3EncryptionKeyring({ legacyKeyValue: encryptionKey })
      : encryptionKey;
  let heartbeatRunning = false;
  let leaseLost = false;
  const heartbeat = setInterval(async () => {
    if (heartbeatRunning || leaseLost) return;
    heartbeatRunning = true;
    try {
      const extended = await client.query(
        `UPDATE identity_l3_submissions
         SET processing_lease_expires_at = statement_timestamp() + ($3::int * INTERVAL '1 millisecond')
         WHERE id = $1 AND status = 'processing'
           AND processing_lease_token = $2
         RETURNING id`,
        [row.id, leaseToken, leaseMs]
      );
      if (!extended.rowCount) leaseLost = true;
    } catch {
      leaseLost = true;
    } finally {
      heartbeatRunning = false;
    }
  }, heartbeatMs);
  heartbeat.unref?.();

  let processingResult;
  let processingError;
  try {
    processingResult = await processMedia({
      objectKey: row.storage_object_key,
      storageRoot,
      tempRoot,
      encryptionKey: parsedKey,
      declaredMimeType: row.media_mime_type,
      openDecryptedStream: ({ objectKey, root, key }) =>
        openIdentityL3Stream({ objectKey, root, tempRoot, key })
    });
  } catch (error) {
    processingError = error;
  } finally {
    clearInterval(heartbeat);
    // Do not race a final in-flight lease extension against the completion or
    // retry transaction on this same PostgreSQL connection.
    while (heartbeatRunning) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }

  if (leaseLost) throw new Error('identity_l3_worker_lease_lost');
  if (!processingError) {
    await beginWorkerTransaction(client);
    try {
      await client.query(
        "SELECT set_config('app.identity_l3_actor_user_id', '', true), set_config('app.identity_l3_reason_code', 'media_processing_completed', true)"
      );
      const completed = await client.query(
        `UPDATE identity_l3_submissions
         SET status = 'pending_review',
             media_duration_seconds = $3,
             processing_completed_at = statement_timestamp(),
             processing_lease_token = NULL,
             processing_lease_expires_at = NULL,
             processing_last_error_code = NULL,
             processing_next_attempt_at = statement_timestamp()
         WHERE id = $1 AND status = 'processing'
           AND processing_lease_token = $2
           AND processing_lease_expires_at > statement_timestamp()
         RETURNING id`,
        [row.id, leaseToken, processingResult.durationSeconds]
      );
      if (!completed.rowCount) throw new Error('identity_l3_worker_lease_lost');
      await commitWorkerTransaction(client);
      return { status: 'pending_review', durationSeconds: processingResult.durationSeconds };
    } catch (error) {
      if (!error?.discardClient) await rollbackWorkerTransaction(client, error);
      throw error;
    }
  }

  const errorCode = safeErrorCode(processingError);
  const terminal = isPermanentIdentityL3ProcessingError(processingError) ||
    row.processing_attempts >= IDENTITY_L3_WORKER_MAX_ATTEMPTS;
  const retryDelay = terminal ? 0 : identityL3RetryDelayMs(row.processing_attempts);
  await beginWorkerTransaction(client);
  try {
    await client.query(
      "SELECT set_config('app.identity_l3_actor_user_id', '', true), set_config('app.identity_l3_reason_code', $1, true)",
      [terminal ? 'media_processing_failed' : 'media_processing_retry']
    );
    const failed = await client.query(
      `UPDATE identity_l3_submissions
       SET status = CASE WHEN $3::boolean THEN 'failed' ELSE 'processing' END,
           processing_lease_token = NULL,
           processing_lease_expires_at = NULL,
           processing_next_attempt_at = statement_timestamp() + ($4::int * INTERVAL '1 millisecond'),
           processing_last_error_code = $5
       WHERE id = $1 AND status = 'processing'
         AND processing_lease_token = $2
       RETURNING id`,
      [row.id, leaseToken, terminal, retryDelay, errorCode]
    );
    if (!failed.rowCount) throw new Error('identity_l3_worker_lease_lost');
    await commitWorkerTransaction(client);
    return { status: terminal ? 'failed' : 'retry_scheduled', errorCode, retryDelay };
  } catch (error) {
    if (!error?.discardClient) await rollbackWorkerTransaction(client, error);
    throw error;
  }
}

export async function runIdentityL3WorkerOnce(pool, options = {}) {
  const claim = await claimIdentityL3Submission(pool, options);
  if (!claim) return { processed: false };
  let discardClientError = null;
  try {
    const result = await processClaimedIdentityL3Submission(pool, claim, options);
    return { processed: true, submissionId: claim.row.id, ...result };
  } catch (error) {
    if (error?.discardClient === true) discardClientError = error;
    throw error;
  } finally {
    if (discardClientError) {
      // Destroy the session rather than trying to unlock/return a connection
      // whose PostgreSQL transaction state is uncertain. Closing it releases
      // the session advisory lock as well.
      claim.client.release(discardClientError);
    } else {
      try {
        await releaseAccountLock(claim.client, claim.row.user_id);
        claim.client.release();
      } catch (error) {
        claim.client.release(error);
        throw error;
      }
    }
  }
}


export const IDENTITY_L3_ORPHAN_SWEEP_LOCK_KEY = 'identity-l3-orphan-sweep';

/**
 * Serialize the orphan inventory and filesystem deletion against every L3 upload.
 * Upload transactions hold the matching shared transaction lock until their
 * published object reference is committed or rolled back.
 */
export async function sweepIdentityL3Orphans(pool, {
  storageRoot = process.env.IDENTITY_L3_STORAGE_DIR,
  olderThanMs
} = {}) {
  if (!storageRoot) throw Object.assign(new Error('l3_storage_root_missing'), { code: 'l3_storage_root_missing' });
  const client = await pool.connect();
  let lockAcquired = false;
  let releaseError;
  try {
    // A lost lock acknowledgement is handled by destroying this session below:
    // PostgreSQL then releases any lock that may have been acquired.
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [IDENTITY_L3_ORPHAN_SWEEP_LOCK_KEY]);
    lockAcquired = true;
    const referenced = await client.query(
      'SELECT storage_object_key FROM identity_l3_submissions WHERE storage_object_key IS NOT NULL'
    );
    return await sweepIdentityL3OrphanObjects({
      root: storageRoot,
      referencedObjectKeys: referenced.rows.map(row => row.storage_object_key),
      ...(olderThanMs === undefined ? {} : { olderThanMs })
    });
  } catch (error) {
    if (!lockAcquired) releaseError = error;
    throw error;
  } finally {
    if (lockAcquired) {
      try {
        const unlocked = await client.query(
          'SELECT pg_advisory_unlock(hashtext($1))',
          [IDENTITY_L3_ORPHAN_SWEEP_LOCK_KEY]
        );
        if (unlocked.rows[0]?.pg_advisory_unlock !== true) {
          throw new Error('identity_l3_orphan_sweep_lock_not_owned');
        }
      } catch (error) {
        // Never return a session that may still own the exclusive sweep lock.
        releaseError = error;
      }
    }
    client.release(releaseError);
    if (lockAcquired && releaseError) throw releaseError;
  }
}

export const IDENTITY_L3_PURGE_MAX_ATTEMPTS = 5;
export const IDENTITY_L3_PURGE_LEASE_MS = 180_000;

export function identityL3PurgeRetryDelayMs(attempt) {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > IDENTITY_L3_PURGE_MAX_ATTEMPTS) {
    throw new RangeError('identity L3 purge attempt is outside the supported range');
  }
  return Math.min(60 * 60_000, 60_000 * (2 ** (attempt - 1)));
}

/**
 * Purge jobs share the account advisory lock with uploads, processing, consent
 * withdrawal and account deletion. A missing file is treated as already deleted,
 * making the unlink -> database-commit crash window safely retryable.
 */
export async function runIdentityL3PurgeOnce(pool, {
  storageRoot = process.env.IDENTITY_L3_STORAGE_DIR,
  deleteObject = deleteIdentityL3Object,
  submissionId = null
} = {}) {
  if (submissionId !== null &&
      (typeof submissionId !== 'string' ||
       !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(submissionId))) {
    throw new TypeError('identity L3 purge submission ID must be a UUID');
  }
  const candidate = await pool.query(
    `SELECT j.id, j.user_id
     FROM identity_l3_media_purge_jobs j
     WHERE j.status IN ('queued', 'processing')
       AND (
         j.attempts < $1
         OR (j.status = 'processing' AND j.attempts >= $1
             AND j.lease_expires_at <= statement_timestamp())
       )
       AND j.next_attempt_at <= statement_timestamp()
       AND (j.lease_expires_at IS NULL OR j.lease_expires_at <= statement_timestamp())
       AND ($2::uuid IS NULL OR j.submission_id = $2)
     ORDER BY j.next_attempt_at, j.created_at, j.id
     LIMIT 1`,
    [IDENTITY_L3_PURGE_MAX_ATTEMPTS, submissionId]
  );
  const selected = candidate.rows[0];
  if (!selected) return { processed: false };

  const client = await pool.connect();
  let lockAcquired = false;
  let transactionOpen = false;
  let discardError = null;
  try {
    lockAcquired = true; // acquisition may succeed even if its acknowledgement is lost.
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [
      `gift-safety-user:${selected.user_id}`
    ]);
    await beginWorkerTransaction(client);
    transactionOpen = true;
    const locked = await client.query(
      `SELECT j.id, j.submission_id, j.user_id, j.attempts, j.status,
              s.status AS submission_status, s.storage_object_key,
              s.media_purged_at
       FROM identity_l3_media_purge_jobs j
       JOIN identity_l3_submissions s
         ON s.id = j.submission_id AND s.user_id = j.user_id
       WHERE j.id = $1
         AND j.status IN ('queued', 'processing')
         AND (
           j.attempts < $2
           OR (j.status = 'processing' AND j.attempts >= $2
               AND j.lease_expires_at <= statement_timestamp())
         )
         AND j.next_attempt_at <= statement_timestamp()
         AND (j.lease_expires_at IS NULL OR j.lease_expires_at <= statement_timestamp())
       FOR UPDATE OF j, s SKIP LOCKED`,
      [selected.id, IDENTITY_L3_PURGE_MAX_ATTEMPTS]
    );
    const job = locked.rows[0];
    if (!job) {
      const rollbackError = new Error('identity_l3_worker_rollback_failed');
      await rollbackWorkerTransaction(client, rollbackError);
      if (rollbackError.discardClient) throw rollbackError;
      transactionOpen = false;
      await releaseAccountLock(client, selected.user_id);
      lockAcquired = false;
      return { processed: false };
    }
    if (!['rejected', 'withdrawn', 'revoked', 'expired', 'failed'].includes(job.submission_status)) {
      throw new Error('identity_l3_purge_submission_not_terminal');
    }
    // A crash during attempt five leaves an expired processing lease that
    // cannot be claimed as a sixth attempt. Convert it to failed so an operator
    // can safely requeue it; deleteObject is idempotent if the prior process
    // had already unlinked the file before crashing.
    if (job.status === 'processing' && job.attempts >= IDENTITY_L3_PURGE_MAX_ATTEMPTS) {
      const exhausted = await client.query(
        `UPDATE identity_l3_media_purge_jobs
         SET status = 'failed',
             lease_token = NULL,
             lease_expires_at = NULL,
             next_attempt_at = statement_timestamp(),
             last_error_code = 'l3_purge_worker_lease_expired_max_attempts',
             updated_at = statement_timestamp()
         WHERE id = $1 AND status = 'processing'
           AND attempts >= $2
           AND lease_expires_at <= statement_timestamp()
         RETURNING id`,
        [job.id, IDENTITY_L3_PURGE_MAX_ATTEMPTS]
      );
      if (!exhausted.rowCount) throw new Error('identity_l3_purge_lease_lost');
      await commitWorkerTransaction(client);
      transactionOpen = false;
      return {
        processed: true,
        purgeJobId: job.id,
        status: 'failed',
        errorCode: 'l3_purge_worker_lease_expired_max_attempts'
      };
    }
    const leaseToken = randomUUID();
    const attempt = job.attempts + 1;
    await client.query(
      `UPDATE identity_l3_media_purge_jobs
       SET status = 'processing', attempts = $2, lease_token = $3,
           lease_expires_at = statement_timestamp() + ($4::int * INTERVAL '1 millisecond'),
           updated_at = statement_timestamp(), last_error_code = NULL
       WHERE id = $1`,
      [job.id, attempt, leaseToken, IDENTITY_L3_PURGE_LEASE_MS]
    );
    await commitWorkerTransaction(client);
    transactionOpen = false;

    try {
      if (job.storage_object_key) {
        if (!storageRoot) throw Object.assign(new Error('l3_storage_root_missing'), { code: 'l3_storage_root_missing' });
        await deleteObject({ objectKey: job.storage_object_key, root: storageRoot });
      }

      await beginWorkerTransaction(client);
      transactionOpen = true;
      await client.query(
        "SELECT set_config('app.identity_l3_actor_user_id', '', true), set_config('app.identity_l3_reason_code', 'media_purged', true)"
      );
      if (job.storage_object_key) {
        const cleared = await client.query(
          `UPDATE identity_l3_submissions
           SET storage_object_key = NULL,
               media_purged_at = COALESCE(media_purged_at, statement_timestamp())
           WHERE id = $1 AND user_id = $2
             AND storage_object_key = $3
             AND status IN ('rejected', 'withdrawn', 'revoked', 'expired', 'failed')
           RETURNING id`,
          [job.submission_id, job.user_id, job.storage_object_key]
        );
        if (!cleared.rowCount) throw Object.assign(new Error('identity_l3_purge_submission_changed'), { code: 'identity_l3_purge_submission_changed' });
      }
      const completed = await client.query(
        `UPDATE identity_l3_media_purge_jobs
         SET status = 'completed', lease_token = NULL, lease_expires_at = NULL,
             completed_at = statement_timestamp(), updated_at = statement_timestamp(),
             last_error_code = NULL
         WHERE id = $1 AND status = 'processing' AND lease_token = $2`,
        [job.id, leaseToken]
      );
      if (!completed.rowCount) throw Object.assign(new Error('identity_l3_purge_lease_lost'), { code: 'identity_l3_purge_lease_lost' });
      if (job.storage_object_key) {
        const storagePathDigest = createHash('sha256').update(job.storage_object_key, 'utf8').digest('hex');
        await client.query(
          `INSERT INTO privacy_recovery_replay_purge_completions
             (ledger_sequence, queue_name, storage_path_sha256)
           SELECT ledger_sequence, 'identity_l3_media', storage_path_sha256
             FROM privacy_recovery_replay_purge_obligations
            WHERE queue_name = 'identity_l3_media'
              AND storage_path_sha256 = $1
           ON CONFLICT (ledger_sequence, queue_name, storage_path_sha256) DO NOTHING`,
          [storagePathDigest]
        );
      }
      // A deleted account retains L3 metadata only until its encrypted object
      // has been physically removed and the purge job is durably completed.
      // Active accounts keep their decision history after ordinary media expiry.
      await purgeDeletedAccountL3SubmissionMetadata(client, job.submission_id, job.user_id);
      await commitWorkerTransaction(client);
      transactionOpen = false;
      return { processed: true, purgeJobId: job.id, status: 'completed' };
    } catch (error) {
      // BEGIN/COMMIT acknowledgement loss marks the session unusable. In
      // particular, never issue ROLLBACK after an ambiguous completion COMMIT.
      if (transactionOpen && !error?.discardClient) {
        if (!error?.discardClient) await rollbackWorkerTransaction(client, error);
        transactionOpen = false;
      }
      if (error?.discardClient) throw error;
      const code = safeErrorCode(error);
      const terminal = attempt >= IDENTITY_L3_PURGE_MAX_ATTEMPTS;
      const delay = terminal ? 0 : identityL3PurgeRetryDelayMs(attempt);
      await beginWorkerTransaction(client);
      transactionOpen = true;
      await client.query(
        `UPDATE identity_l3_media_purge_jobs
         SET status = $3, lease_token = NULL, lease_expires_at = NULL,
             next_attempt_at = statement_timestamp() + ($4::int * INTERVAL '1 millisecond'),
             last_error_code = $5, updated_at = statement_timestamp()
         WHERE id = $1 AND status = 'processing' AND lease_token = $2`,
        [job.id, leaseToken, terminal ? 'failed' : 'queued', delay, code]
      );
      await commitWorkerTransaction(client);
      transactionOpen = false;
      const errorDiagnostic = typeof error?.message === 'string' &&
        /^[a-zA-Z0-9 _.:()'-]{1,180}$/.test(error.message)
        ? error.message : code;
      return {
        processed: true,
        purgeJobId: job.id,
        status: terminal ? 'failed' : 'retry_scheduled',
        errorCode: code,
        errorDiagnostic
      };
    }
  } catch (error) {
    if (error?.discardClient) discardError = error;
    if (transactionOpen && !discardError) {
      if (!error?.discardClient) await rollbackWorkerTransaction(client, error);
      transactionOpen = false;
      if (error?.discardClient) discardError = error;
    }
    throw error;
  } finally {
    if (lockAcquired && !discardError) {
      try {
        await releaseAccountLock(client, selected.user_id);
      } catch (error) {
        discardError = error;
      }
    }
    client.release(discardError || undefined);
  }
}

async function main() {
  const purgeOnly = process.argv.includes('--purge-only');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for the identity L3 worker');
  const hasL3EncryptionConfig = Boolean(
    (process.env.IDENTITY_L3_ENCRYPTION_KEYRING && process.env.IDENTITY_L3_ACTIVE_KEY_ID) ||
    process.env.IDENTITY_L3_ENCRYPTION_KEY
  );
  if (!process.env.IDENTITY_L3_STORAGE_DIR || (!purgeOnly && (!process.env.IDENTITY_L3_TEMP_DIR || !hasL3EncryptionConfig))) {
    throw new Error('identity L3 encrypted storage is not configured');
  }
  if (!purgeOnly) {
    await assertIdentityL3StorageReady({
      root: process.env.IDENTITY_L3_STORAGE_DIR,
      tempRoot: process.env.IDENTITY_L3_TEMP_DIR,
      key: parseIdentityL3EncryptionKeyring()
    });
    await clearIdentityL3TemporaryFiles({ root: process.env.IDENTITY_L3_TEMP_DIR });
  } else {
    await assertIdentityL3StorageRootReady({ root: process.env.IDENTITY_L3_STORAGE_DIR });
  }
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 2,
    connectionTimeoutMillis: 5_000,
    ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined
  });
  let stopping = false;
  let lastOrphanSweepAt = 0;
  const stop = () => { stopping = true; };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    while (!stopping) {
      if (purgeOnly && Date.now() - lastOrphanSweepAt >= 60 * 60 * 1000) {
        const sweep = await sweepIdentityL3Orphans(pool);
        lastOrphanSweepAt = Date.now();
        if (sweep.deletedCount > 0) console.log('Identity L3 orphan files removed:', sweep.deletedCount);
      }
      const result = purgeOnly
        ? await runIdentityL3PurgeOnce(pool)
        : await runIdentityL3WorkerOnce(pool);
      if (!result.processed && !stopping) {
        await new Promise(resolve => setTimeout(resolve, 1_500));
      } else if (result.processed) {
        console.log('Identity L3 worker job completed:', JSON.stringify(result));
      }
    }
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('Identity L3 worker stopped:', safeErrorCode(error));
    process.exitCode = 1;
  });
}
