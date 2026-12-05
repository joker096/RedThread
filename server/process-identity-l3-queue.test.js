import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import {
  IDENTITY_L3_WORKER_MAX_ATTEMPTS,
  IDENTITY_L3_WORKER_LEASE_MS,
  claimIdentityL3Submission,
  processClaimedIdentityL3Submission,
  runIdentityL3WorkerOnce,
  identityL3RetryDelayMs,
  isPermanentIdentityL3ProcessingError,
  IDENTITY_L3_PURGE_MAX_ATTEMPTS,
  IDENTITY_L3_ORPHAN_SWEEP_LOCK_KEY,
  identityL3PurgeRetryDelayMs,
  runIdentityL3PurgeOnce,
  sweepIdentityL3Orphans
} from './process-identity-l3-queue.js';
import { IdentityL3MediaProcessingError } from './identityL3MediaProcessing.js';

test('L3 worker leases and retry limits are bounded', () => {
  assert.equal(IDENTITY_L3_WORKER_LEASE_MS, 180_000);
  assert.equal(IDENTITY_L3_WORKER_MAX_ATTEMPTS, 5);
  assert.equal(identityL3RetryDelayMs(1), 60_000);
  assert.equal(identityL3RetryDelayMs(2), 120_000);
  assert.equal(identityL3RetryDelayMs(5), 960_000);
  for (const attempt of [0, 6, 1.5, '1']) {
    assert.throws(() => identityL3RetryDelayMs(attempt), RangeError);
  }
});

test('L3 worker retries infrastructure failures but terminally rejects invalid or malicious media', () => {
  assert.equal(
    isPermanentIdentityL3ProcessingError(new IdentityL3MediaProcessingError('l3_media_scanner_unavailable')),
    false
  );
  assert.equal(
    isPermanentIdentityL3ProcessingError(new IdentityL3MediaProcessingError('l3_media_probe_timeout')),
    false
  );
  assert.equal(
    isPermanentIdentityL3ProcessingError(new IdentityL3MediaProcessingError('l3_media_malware_detected')),
    true
  );
  assert.equal(
    isPermanentIdentityL3ProcessingError(new IdentityL3MediaProcessingError('l3_media_format_or_codec_invalid')),
    true
  );
  assert.equal(isPermanentIdentityL3ProcessingError(new Error('unknown failure')), false);
});

function fakeClient({ active = true, lockedRow = true, updateRowCount = 1, processingAttempts = 0, processingStatus = 'uploaded' } = {}) {
  const calls = [];
  return {
    calls,
    released: false,
    async query(sql, params = []) {
      const statement = String(sql);
      calls.push({ sql: statement, params });
      if (statement.includes('SELECT id FROM users')) {
        return { rows: active ? [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }] : [], rowCount: active ? 1 : 0 };
      }
      if (statement.includes('SELECT id, user_id, status, storage_object_key')) {
        return {
          rows: lockedRow ? [{
            id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            status: processingStatus,
            storage_object_key: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            media_mime_type: 'video/mp4',
            processing_attempts: processingAttempts,
            processing_lease_expires_at: processingStatus === 'processing' ? new Date(0) : null
          }] : [],
          rowCount: lockedRow ? 1 : 0
        };
      }
      if (statement.includes('UPDATE identity_l3_submissions')) {
        return { rows: updateRowCount ? [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }] : [], rowCount: updateRowCount };
      }
      return { rows: [], rowCount: 0 };
    },
    release() { this.released = true; }
  };
}

test('L3 worker skips empty queues without reserving a PostgreSQL connection', async () => {
  let connects = 0;
  const pool = {
    async query() { return { rows: [], rowCount: 0 }; },
    async connect() { connects += 1; throw new Error('must not connect for an empty queue'); }
  };
  assert.equal(await claimIdentityL3Submission(pool), null);
  assert.equal(connects, 0);
});

test('L3 worker releases the account lock and connection when the account is no longer active', async () => {
  const client = fakeClient({ active: false });
  const pool = {
    async query() {
      return { rows: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }], rowCount: 1 };
    },
    async connect() { return client; }
  };
  assert.equal(await claimIdentityL3Submission(pool), null);
  assert.ok(client.calls.some(call => call.sql === 'ROLLBACK'));
  assert.ok(client.calls.some(call => call.sql.includes('pg_advisory_unlock')));
  assert.equal(client.released, true);
});

test('L3 worker terminalizes an expired final-attempt lease instead of stranding the submission', async () => {
  const client = fakeClient({ processingAttempts: IDENTITY_L3_WORKER_MAX_ATTEMPTS, processingStatus: 'processing' });
  const pool = {
    async query() {
      return { rows: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }], rowCount: 1 };
    },
    async connect() { return client; }
  };
  assert.equal(await claimIdentityL3Submission(pool), null);
  const terminalize = client.calls.find(call =>
    call.sql.includes("SET status = 'failed'") &&
    call.sql.includes('l3_processing_worker_lease_expired_max_attempts')
  );
  assert.ok(terminalize, 'an expired fifth processing lease must become a terminal failed submission');
  assert.equal(terminalize.params[2], IDENTITY_L3_WORKER_MAX_ATTEMPTS);
  assert.ok(client.calls.some(call => call.sql === 'COMMIT'));
  assert.ok(client.calls.some(call => call.sql.includes('pg_advisory_unlock')));
  assert.equal(client.released, true);
});

test('L3 worker claims under the account safety lock with SKIP LOCKED and a unique fencing token', async () => {
  const client = fakeClient();
  const pool = {
    async query() {
      return { rows: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }], rowCount: 1 };
    },
    async connect() { return client; }
  };
  const claim = await claimIdentityL3Submission(pool);
  assert.ok(claim);
  assert.match(claim.leaseToken, /^[0-9a-f-]{36}$/);
  assert.ok(client.calls.some(call => call.sql.includes('pg_advisory_lock')));
  assert.ok(client.calls.some(call => call.sql.includes('FOR UPDATE SKIP LOCKED')));
  assert.ok(client.calls.some(call => call.sql.includes('processing_lease_token = $2')));
  assert.equal(client.released, false, 'the session lock and connection remain held during processing');
  await claim.client.query('SELECT pg_advisory_unlock(hashtext($1))', [claim.lockKey]);
  claim.client.release();
});

test('L3 worker only advances a submission after processing and fences completion by lease token', async () => {
  const client = fakeClient();
  const claim = {
    client,
    leaseToken: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    row: {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      storage_object_key: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      media_mime_type: 'video/mp4',
      processing_attempts: 1
    }
  };
  const result = await processClaimedIdentityL3Submission({}, claim, {
    storageRoot: '/private/l3',
    tempRoot: '/private/l3-scratch',
    encryptionKey: '8f'.repeat(32),
    heartbeatMs: 60_000,
    processMedia: async input => {
      assert.equal(input.objectKey, claim.row.storage_object_key);
      assert.equal(input.tempRoot, '/private/l3-scratch',
        'the processor must not fall back to the container default /tmp');
      assert.equal(input.declaredMimeType, 'video/mp4');
      return { durationSeconds: 42, sizeBytes: 1024 };
    }
  });
  assert.deepEqual(result, { status: 'pending_review', durationSeconds: 42 });
  const completion = client.calls.find(call => call.sql.includes("SET status = 'pending_review'"));
  assert.ok(completion);
  assert.match(completion.sql, /processing_lease_token = \$2/);
  assert.match(completion.sql, /processing_lease_expires_at > statement_timestamp\(\)/);
  assert.equal(completion.params[2], 42);
});

test('L3 worker uses the versioned keyring when the legacy key is absent', async () => {
  const original = {
    legacy: process.env.IDENTITY_L3_ENCRYPTION_KEY,
    keyring: process.env.IDENTITY_L3_ENCRYPTION_KEYRING,
    active: process.env.IDENTITY_L3_ACTIVE_KEY_ID
  };
  process.env.IDENTITY_L3_ENCRYPTION_KEY = '';
  process.env.IDENTITY_L3_ENCRYPTION_KEYRING = JSON.stringify({ current: 'a1'.repeat(32) });
  process.env.IDENTITY_L3_ACTIVE_KEY_ID = 'current';
  try {
    const client = fakeClient();
    const claim = {
      client,
      leaseToken: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      row: {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        storage_object_key: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        media_mime_type: 'video/mp4',
        processing_attempts: 1
      }
    };
    const result = await processClaimedIdentityL3Submission({}, claim, {
      storageRoot: '/private/l3',
      tempRoot: '/private/l3-scratch',
      heartbeatMs: 60_000,
      processMedia: async input => {
        assert.equal(input.encryptionKey.activeKeyId, 'current');
        assert.equal(input.encryptionKey.keys.get('current').toString('hex'), 'a1'.repeat(32));
        return { durationSeconds: 42, sizeBytes: 1024 };
      }
    });
    assert.deepEqual(result, { status: 'pending_review', durationSeconds: 42 });
  } finally {
    if (original.legacy === undefined) delete process.env.IDENTITY_L3_ENCRYPTION_KEY;
    else process.env.IDENTITY_L3_ENCRYPTION_KEY = original.legacy;
    if (original.keyring === undefined) delete process.env.IDENTITY_L3_ENCRYPTION_KEYRING;
    else process.env.IDENTITY_L3_ENCRYPTION_KEYRING = original.keyring;
    if (original.active === undefined) delete process.env.IDENTITY_L3_ACTIVE_KEY_ID;
    else process.env.IDENTITY_L3_ACTIVE_KEY_ID = original.active;
  }
});

test('L3 worker discards a connection when transaction rollback fails', async () => {
  const calls = [];
  let submissionUpdates = 0;
  let releasedWithError = null;
  const client = {
    async query(sql) {
      const statement = String(sql);
      calls.push(statement);
      if (statement.includes('SELECT id FROM users')) {
        return { rows: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }], rowCount: 1 };
      }
      if (statement.includes('SELECT id, user_id, status, storage_object_key')) {
        return {
          rows: [{
            id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            status: 'uploaded',
            storage_object_key: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            media_mime_type: 'video/mp4',
            processing_attempts: 0
          }],
          rowCount: 1
        };
      }
      if (statement.includes('UPDATE identity_l3_submissions')) {
        submissionUpdates += 1;
        if (submissionUpdates === 1) {
          return { rows: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }], rowCount: 1 };
        }
        throw new Error('completion_write_failed');
      }
      if (statement === 'ROLLBACK') throw new Error('rollback_failed');
      return { rows: [], rowCount: 0 };
    },
    release(error) { releasedWithError = error || null; }
  };
  const pool = {
    async query() {
      return { rows: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }], rowCount: 1 };
    },
    async connect() { return client; }
  };

  await assert.rejects(
    runIdentityL3WorkerOnce(pool, {
      storageRoot: '/private/l3',
      tempRoot: '/private/l3-scratch',
      encryptionKey: '8f'.repeat(32),
      heartbeatMs: 60_000,
      processMedia: async () => ({ durationSeconds: 42, sizeBytes: 1024 })
    }),
    error => error.message === 'completion_write_failed' &&
      error.discardClient === true &&
      error.rollbackError?.message === 'rollback_failed'
  );
  assert.ok(releasedWithError,
    'the PostgreSQL client must be destroyed rather than returned to the pool');
  assert.ok(!calls.some(statement => statement.includes('pg_advisory_unlock')),
    'do not issue more SQL on a connection whose transaction state is uncertain');
});

test('L3 worker schedules infrastructure retries but terminally fails malware detections', async () => {
  const makeClaim = () => ({
    client: fakeClient(),
    leaseToken: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    row: {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      storage_object_key: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      media_mime_type: 'video/mp4',
      processing_attempts: 1
    }
  });
  const options = {
    storageRoot: '/private/l3',
    tempRoot: '/private/l3-scratch',
    encryptionKey: '8f'.repeat(32),
    heartbeatMs: 60_000
  };
  const retryClaim = makeClaim();
  const retry = await processClaimedIdentityL3Submission({}, retryClaim, {
    ...options,
    processMedia: async () => { throw new IdentityL3MediaProcessingError('l3_media_scanner_unavailable'); }
  });
  assert.equal(retry.status, 'retry_scheduled');
  assert.equal(retry.retryDelay, 60_000);
  const retryUpdate = retryClaim.client.calls.find(call => call.sql.includes('UPDATE identity_l3_submissions'));
  assert.match(retryUpdate.sql, /ELSE 'processing'/);

  const malwareClaim = makeClaim();
  const failed = await processClaimedIdentityL3Submission({}, malwareClaim, {
    ...options,
    processMedia: async () => { throw new IdentityL3MediaProcessingError('l3_media_malware_detected'); }
  });
  assert.equal(failed.status, 'failed');
  const failedUpdate = malwareClaim.client.calls.find(call => call.sql.includes('UPDATE identity_l3_submissions'));
  assert.match(failedUpdate.sql, /THEN 'failed'/);
});

function fakePurgePool({ job = true, attempts = 0, jobStatus = 'queued' } = {}) {
  const calls = [];
  let released = false;
  const client = {
    calls,
    get released() { return released; },
    async query(sql, params = []) {
      const statement = String(sql);
      calls.push({ sql: statement, params });
      if (statement.includes('SELECT j.id, j.submission_id, j.user_id, j.attempts, j.status')) {
        return {
          rows: job ? [{
            id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            submission_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            attempts,
            status: jobStatus,
            submission_status: 'withdrawn',
            storage_object_key: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            media_purged_at: null
          }] : [],
          rowCount: job ? 1 : 0
        };
      }
      if (statement.includes('UPDATE identity_l3_submissions')) {
        return { rows: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }], rowCount: 1 };
      }
      if (statement.includes('UPDATE identity_l3_media_purge_jobs') &&
          statement.includes("SET status = 'completed'")) {
        return { rows: [{ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
    release() { released = true; }
  };
  return {
    client,
    pool: {
      async query() {
        return {
          rows: job ? [{
            id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
          }] : [],
          rowCount: job ? 1 : 0
        };
      },
      async connect() { return client; }
    }
  };
}

test('L3 purge retries use bounded exponential delays', () => {
  assert.equal(IDENTITY_L3_PURGE_MAX_ATTEMPTS, 5);
  assert.equal(identityL3PurgeRetryDelayMs(1), 60_000);
  assert.equal(identityL3PurgeRetryDelayMs(2), 120_000);
  assert.equal(identityL3PurgeRetryDelayMs(5), 960_000);
  for (const attempt of [0, 6, 1.5, '1']) {
    assert.throws(() => identityL3PurgeRetryDelayMs(attempt), RangeError);
  }
});

test('L3 purge worker marks an expired fifth lease failed so it can be manually requeued', async () => {
  const { pool, client } = fakePurgePool({
    attempts: IDENTITY_L3_PURGE_MAX_ATTEMPTS,
    jobStatus: 'processing'
  });
  const deleted = [];
  const result = await runIdentityL3PurgeOnce(pool, {
    storageRoot: '/private/l3',
    deleteObject: async input => { deleted.push(input); return true; }
  });
  assert.deepEqual(result, {
    processed: true,
    purgeJobId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    status: 'failed',
    errorCode: 'l3_purge_worker_lease_expired_max_attempts'
  });
  assert.deepEqual(deleted, [], 'an expired final lease must be terminalized before attempting a sixth delete');
  const terminalize = client.calls.find(call =>
    call.sql.includes("SET status = 'failed'") &&
    call.sql.includes('l3_purge_worker_lease_expired_max_attempts')
  );
  assert.ok(terminalize);
  assert.equal(terminalize.params[1], IDENTITY_L3_PURGE_MAX_ATTEMPTS);
  assert.ok(client.calls.some(call => call.sql === 'COMMIT'));
  assert.ok(client.calls.some(call => call.sql.includes('pg_advisory_unlock')));
  assert.equal(client.released, true);
});

test('L3 purge worker deletes encrypted media under the account lock and clears the DB key only after unlink', async () => {
  const { pool, client } = fakePurgePool();
  const deleted = [];
  const result = await runIdentityL3PurgeOnce(pool, {
    storageRoot: '/private/l3',
    deleteObject: async input => { deleted.push(input); return true; }
  });
  assert.deepEqual(result, {
    processed: true,
    purgeJobId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    status: 'completed'
  });
  assert.deepEqual(deleted, [{
    objectKey: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    root: '/private/l3'
  }]);
  const recoveryProof = client.calls.find(call =>
    call.sql.includes('INSERT INTO privacy_recovery_replay_purge_completions')
  );
  assert.ok(recoveryProof, 'successful L3 unlink must persist recovery completion evidence');
  assert.equal(
    recoveryProof.params[0],
    createHash('sha256').update('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'utf8').digest('hex')
  );
  const clearIndex = client.calls.findIndex(call => call.sql.includes('UPDATE identity_l3_submissions'));
  const completeIndex = client.calls.findIndex(call =>
    call.sql.includes("SET status = 'completed'") && call.sql.includes('identity_l3_media_purge_jobs')
  );
  const deletedAccountMetadataCleanupIndex = client.calls.findIndex(call =>
    call.sql.includes('DELETE FROM identity_l3_submissions AS s') &&
    call.sql.includes("u.status = 'deleted'")
  );
  assert.ok(clearIndex >= 0 && completeIndex > clearIndex);
  assert.ok(
    deletedAccountMetadataCleanupIndex > completeIndex,
    'deleted-account L3 metadata cleanup must run only after the purge job is marked completed'
  );
  assert.ok(client.calls.some(call => call.sql.includes('pg_advisory_lock')));
  assert.ok(client.calls.some(call => call.sql.includes('pg_advisory_unlock')));
  assert.equal(client.released, true);
});

test('L3 purge destroys its connection after an ambiguous completion COMMIT', async () => {
  const { pool, client } = fakePurgePool();
  const originalQuery = client.query.bind(client);
  let commitCount = 0;
  client.query = async (sql, params = []) => {
    if (sql === 'COMMIT') {
      commitCount += 1;
      // The first COMMIT persists the lease. The second is sent after unlink;
      // its acknowledgement is lost, so the worker must discard the session.
      if (commitCount === 2) throw new Error('simulated_lost_completion_commit');
    }
    return originalQuery(sql, params);
  };

  let unlinkCalls = 0;
  await assert.rejects(
    runIdentityL3PurgeOnce(pool, {
      storageRoot: '/private/l3',
      deleteObject: async () => { unlinkCalls += 1; return true; }
    }),
    error => error.message === 'simulated_lost_completion_commit' && error.discardClient === true
  );
  assert.equal(unlinkCalls, 1);
  assert.equal(client.calls.some(call => call.sql === 'ROLLBACK'), false,
    'ROLLBACK cannot determine whether the completion COMMIT succeeded');
  assert.equal(client.released, true);
});
test('L3 purge worker retries storage failures without clearing the encrypted object key', async () => {
  const { pool, client } = fakePurgePool();
  const result = await runIdentityL3PurgeOnce(pool, {
    storageRoot: '/private/l3',
    deleteObject: async () => { throw Object.assign(new Error('storage unavailable'), { code: 'l3_storage_root_unsafe' }); }
  });
  assert.equal(result.status, 'retry_scheduled');
  assert.equal(result.errorCode, 'l3_storage_root_unsafe');
  assert.equal(client.calls.some(call => call.sql.includes('UPDATE identity_l3_submissions')), false);
  const retry = client.calls.find(call =>
    call.sql.includes('UPDATE identity_l3_media_purge_jobs') && call.sql.includes('SET status = $3')
  );
  assert.equal(retry.params[2], 'queued');
  assert.equal(retry.params[3], 60_000);
});

test('L3 purge worker does not connect when no deletion is due', async () => {
  let connects = 0;
  const pool = {
    async query() { return { rows: [], rowCount: 0 }; },
    async connect() { connects += 1; throw new Error('unexpected connection'); }
  };
  assert.deepEqual(await runIdentityL3PurgeOnce(pool), { processed: false });
  assert.equal(connects, 0);
});


test('L3 submission claim destroys its connection after a lost BEGIN acknowledgement', async () => {
  const calls = [];
  let releasedWith = null;
  const client = {
    async query(sql) {
      calls.push(String(sql));
      if (sql === 'BEGIN') throw Object.assign(new Error('claim_begin_ack_lost'), { code: '08006' });
      return { rows: [], rowCount: 0 };
    },
    release(error) { releasedWith = error || null; }
  };
  const pool = {
    async query() {
      return { rows: [{
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      }], rowCount: 1 };
    },
    async connect() { return client; }
  };
  await assert.rejects(
    claimIdentityL3Submission(pool),
    error => error.message === 'claim_begin_ack_lost' && error.discardClient === true
  );
  assert.ok(calls.includes('SELECT pg_advisory_lock(hashtext($1))'));
  assert.ok(calls.includes('BEGIN'));
  assert.ok(!calls.includes('SELECT pg_advisory_unlock(hashtext($1))'),
    'do not issue SQL after the BEGIN acknowledgement was lost');
  assert.equal(releasedWith?.message, 'claim_begin_ack_lost');
});

test('L3 purge worker destroys its connection when BEGIN acknowledgement is lost after media deletion', async () => {
  const { pool, client } = fakePurgePool();
  const originalQuery = client.query.bind(client);
  const calls = [];
  let beginCount = 0;
  let releasedWith = null;
  client.query = async (sql, params) => {
    calls.push(String(sql));
    if (sql === 'BEGIN' && ++beginCount === 2) {
      throw Object.assign(new Error('purge_commit_begin_ack_lost'), { code: '08006' });
    }
    return originalQuery(sql, params);
  };
  client.release = error => { releasedWith = error || null; };
  const deleted = [];
  await assert.rejects(
    runIdentityL3PurgeOnce(pool, {
      storageRoot: '/private/l3',
      deleteObject: async input => { deleted.push(input); return true; }
    }),
    error => error.message === 'purge_commit_begin_ack_lost' && error.discardClient === true
  );
  assert.equal(deleted.length, 1, 'encrypted object deletion happened before the DB completion transaction');
  assert.ok(!calls.some(sql => sql.includes('pg_advisory_unlock')),
    'do not unlock through a connection whose transaction state is uncertain');
  assert.equal(releasedWith?.message, 'purge_commit_begin_ack_lost');
});


test('L3 submission claim destroys its connection after an ambiguous COMMIT', async () => {
  const client = fakeClient();
  const commitFailure = new Error('l3_claim_commit_ack_lost');
  const originalQuery = client.query.bind(client);
  let releasedWith = null;
  client.query = async (sql, params) => {
    if (sql === 'COMMIT') throw commitFailure;
    return originalQuery(sql, params);
  };
  client.release = error => { client.released = true; releasedWith = error || null; };
  const pool = {
    async query() {
      return { rows: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }], rowCount: 1 };
    },
    async connect() { return client; }
  };
  await assert.rejects(claimIdentityL3Submission(pool), error =>
    error.message === 'l3_claim_commit_ack_lost' && error.discardClient === true
  );
  assert.equal(client.calls.some(call => call.sql === 'ROLLBACK'), false);
  assert.equal(releasedWith, commitFailure);
});

test('L3 purge destroys its connection after completion COMMIT acknowledgement is lost', async () => {
  const { pool, client } = fakePurgePool();
  const commitFailure = new Error('l3_purge_commit_ack_lost');
  const originalQuery = client.query.bind(client);
  let commitCount = 0;
  let releasedWith = null;
  const deleted = [];
  client.query = async (sql, params) => {
    if (sql === 'COMMIT' && ++commitCount === 2) throw commitFailure;
    return originalQuery(sql, params);
  };
  client.release = error => { releasedWith = error || null; };
  await assert.rejects(
    runIdentityL3PurgeOnce(pool, {
      storageRoot: '/private/l3',
      deleteObject: async input => { deleted.push(input); return true; }
    }),
    error => error.message === 'l3_purge_commit_ack_lost' && error.discardClient === true
  );
  assert.equal(deleted.length, 1);
  assert.equal(releasedWith, commitFailure);
});


test('L3 claim destroys its session after ROLLBACK fails on an inactive account path', async () => {
  const client = fakeClient({ active: false });
  const originalQuery = client.query.bind(client);
  const calls = [];
  let releasedWith = null;
  client.query = async (sql, params) => {
    calls.push(String(sql));
    if (String(sql) === 'ROLLBACK') throw new Error('claim_rollback_connection_lost');
    return originalQuery(sql, params);
  };
  client.release = error => { client.released = true; releasedWith = error || null; };
  const pool = {
    async query() {
      return { rows: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }], rowCount: 1 };
    },
    async connect() { return client; }
  };

  await assert.rejects(claimIdentityL3Submission(pool), error =>
    error.message === 'identity_l3_worker_rollback_failed' &&
    error.discardClient === true &&
    error.rollbackError?.message === 'claim_rollback_connection_lost'
  );
  assert.equal(calls.filter(sql => sql === 'ROLLBACK').length, 1,
    'a failed ROLLBACK must not be retried on the same uncertain session');
  assert.equal(calls.some(sql => sql.includes('pg_advisory_unlock')), false);
  assert.equal(releasedWith?.discardClient, true);
});

test('L3 purge destroys its session after ROLLBACK fails while releasing an empty claim', async () => {
  const { pool, client } = fakePurgePool();
  const originalQuery = client.query.bind(client);
  const calls = [];
  let releasedWith = null;
  client.query = async (sql, params) => {
    calls.push(String(sql));
    if (String(sql).includes('SELECT j.id, j.submission_id, j.user_id, j.attempts, j.status')) {
      return { rows: [], rowCount: 0 };
    }
    if (String(sql) === 'ROLLBACK') throw new Error('purge_rollback_connection_lost');
    return originalQuery(sql, params);
  };
  client.release = error => { releasedWith = error || null; };

  await assert.rejects(runIdentityL3PurgeOnce(pool), error =>
    error.message === 'identity_l3_worker_rollback_failed' &&
    error.discardClient === true &&
    error.rollbackError?.message === 'purge_rollback_connection_lost'
  );
  assert.equal(calls.filter(sql => sql === 'ROLLBACK').length, 1,
    'a failed ROLLBACK must not be retried on the same uncertain session');
  assert.equal(calls.some(sql => sql.includes('pg_advisory_unlock')), false);
  assert.equal(releasedWith?.discardClient, true);
});


test('L3 claim attempts to release a session lock after its acquisition acknowledgement is lost', async () => {
  const client = fakeClient();
  const originalQuery = client.query.bind(client);
  const calls = [];
  let releasedWith = null;
  client.query = async (sql, params) => {
    calls.push(String(sql));
    if (String(sql).includes('pg_advisory_lock(hashtext($1))')) {
      throw new Error('claim_lock_ack_lost');
    }
    if (String(sql).includes('pg_advisory_unlock(hashtext($1))')) {
      return { rows: [{ pg_advisory_unlock: true }], rowCount: 1 };
    }
    return originalQuery(sql, params);
  };
  client.release = error => { client.released = true; releasedWith = error || null; };
  const pool = {
    async query() {
      return { rows: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }], rowCount: 1 };
    },
    async connect() { return client; }
  };

  await assert.rejects(claimIdentityL3Submission(pool), /claim_lock_ack_lost/);
  assert.equal(calls.filter(sql => sql.includes('pg_advisory_unlock(hashtext($1))')).length, 1);
  assert.equal(client.released, true);
  assert.equal(releasedWith, null, 'a confirmed unlock leaves the connection reusable');
});

test('L3 purge attempts to release a session lock after its acquisition acknowledgement is lost', async () => {
  const { pool, client } = fakePurgePool();
  const originalQuery = client.query.bind(client);
  const calls = [];
  let releasedWith = null;
  client.query = async (sql, params) => {
    calls.push(String(sql));
    if (String(sql).includes('pg_advisory_lock(hashtext($1))')) {
      throw new Error('purge_lock_ack_lost');
    }
    if (String(sql).includes('pg_advisory_unlock(hashtext($1))')) {
      return { rows: [{ pg_advisory_unlock: true }], rowCount: 1 };
    }
    return originalQuery(sql, params);
  };
  client.release = error => { releasedWith = error || null; };

  await assert.rejects(runIdentityL3PurgeOnce(pool), /purge_lock_ack_lost/);
  assert.equal(calls.filter(sql => sql.includes('pg_advisory_unlock(hashtext($1))')).length, 1);
  assert.equal(releasedWith, null, 'a confirmed unlock leaves the connection reusable');
});


test('L3 orphan sweep holds the exclusive upload barrier through reference inventory and file sweep', async () => {
  const storageRoot = await mkdtemp(path.join(tmpdir(), 'vow-l3-orphan-lock-'));
  const calls = [];
  let releasedWith = null;
  const client = {
    async query(sql, params = []) {
      calls.push({ sql: String(sql), params });
      if (String(sql).includes('pg_advisory_lock(hashtext($1))')) return { rows: [{ pg_advisory_lock: null }] };
      if (String(sql).includes('SELECT storage_object_key')) return { rows: [] };
      if (String(sql).includes('pg_advisory_unlock(hashtext($1))')) return { rows: [{ pg_advisory_unlock: true }] };
      throw new Error('unexpected_sweep_query');
    },
    release(error) { releasedWith = error || null; }
  };
  const pool = { async connect() { return client; } };
  try {
    const result = await sweepIdentityL3Orphans(pool, { storageRoot });
    assert.deepEqual(result, { deletedCount: 0 });
    assert.equal(calls.length, 3);
    assert.match(calls[0].sql, /pg_advisory_lock/);
    assert.equal(calls[0].params[0], IDENTITY_L3_ORPHAN_SWEEP_LOCK_KEY);
    assert.match(calls[1].sql, /SELECT storage_object_key/);
    assert.match(calls[2].sql, /pg_advisory_unlock/);
    assert.equal(calls[2].params[0], IDENTITY_L3_ORPHAN_SWEEP_LOCK_KEY);
    assert.equal(releasedWith, null);
  } finally {
    await rm(storageRoot, { recursive: true, force: true });
  }
});

test('L3 orphan sweep destroys a session if the exclusive lock acknowledgement is lost', async () => {
  let releasedWith = null;
  const failure = new Error('orphan_sweep_lock_ack_lost');
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(String(sql));
      if (String(sql).includes('pg_advisory_lock(hashtext($1))')) throw failure;
      throw new Error('unexpected_query_after_lock_failure');
    },
    release(error) { releasedWith = error || null; }
  };
  await assert.rejects(
    sweepIdentityL3Orphans({ async connect() { return client; } }, { storageRoot: '/unused' }),
    error => error === failure
  );
  assert.equal(calls.length, 1, 'a lost acquisition acknowledgement must not issue follow-up SQL');
  assert.equal(releasedWith, failure, 'destroying the session releases a possibly acquired lock');
});

test('L3 orphan sweep destroys a session if exclusive lock release cannot be confirmed', async () => {
  const storageRoot = await mkdtemp(path.join(tmpdir(), 'vow-l3-orphan-unlock-'));
  let releasedWith = null;
  const client = {
    async query(sql) {
      if (String(sql).includes('pg_advisory_lock(hashtext($1))')) return { rows: [{}] };
      if (String(sql).includes('SELECT storage_object_key')) return { rows: [] };
      if (String(sql).includes('pg_advisory_unlock(hashtext($1))')) return { rows: [{ pg_advisory_unlock: false }] };
      throw new Error('unexpected_query');
    },
    release(error) { releasedWith = error || null; }
  };
  try {
    await sweepIdentityL3Orphans({ async connect() { return client; } }, { storageRoot });
    assert.fail('unconfirmed lock release must fail closed');
  } catch (error) {
    assert.match(error.message, /identity_l3_orphan_sweep_lock_not_owned/);
    assert.ok(releasedWith, 'session with possibly-held lock must be destroyed');
  } finally {
    await rm(storageRoot, { recursive: true, force: true });
  }
});
