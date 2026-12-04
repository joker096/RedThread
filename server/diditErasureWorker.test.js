import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIDIT_ERASURE_MAX_ATTEMPTS,
  diditErasureRetryDelayMs,
  processDiditErasureJobs
} from './diditErasureWorker.js';

test('Didit erasure retry delay is bounded exponential backoff', () => {
  assert.equal(diditErasureRetryDelayMs(1), 30_000);
  assert.equal(diditErasureRetryDelayMs(2), 60_000);
  assert.equal(diditErasureRetryDelayMs(DIDIT_ERASURE_MAX_ATTEMPTS), 60 * 60_000);
  assert.throws(() => diditErasureRetryDelayMs(0), /outside the supported range/);
});

test('Didit erasure worker is idle when no durable obligations are ready', async () => {
  let claims = 0;
  const pool = {
    async query(sql) {
      claims += 1;
      assert.match(sql, /identity_verification_erasure_jobs/);
      return { rowCount: 0, rows: [] };
    },
    async connect() { throw new Error('no connection should be acquired without a claimed job'); }
  };
  const result = await processDiditErasureJobs({ pool, limit: 3 });
  assert.deepEqual(result, {
    claimed: 0, completed: 0, continued: 0, deferred: 0, review: 0, leaseLost: 0
  });
  assert.equal(claims, 1);
});

test('Didit erasure worker validates bounded options before database access', async () => {
  const pool = { async query() { throw new Error('must not query'); }, async connect() {} };
  await assert.rejects(processDiditErasureJobs({ pool, limit: 0 }), /options are invalid/);
  await assert.rejects(processDiditErasureJobs({ pool, sessionBatchSize: 26 }), /options are invalid/);
  await assert.rejects(processDiditErasureJobs({ pool: {} }), /options are invalid/);
});
