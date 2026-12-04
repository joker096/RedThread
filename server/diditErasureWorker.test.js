import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIDIT_ERASURE_BACKOFF_CAP_ATTEMPT,
  diditErasureRetryDelayMs,
  processDiditErasureJobs
} from './diditErasureWorker.js';

test('Didit erasure retry delay is bounded exponential backoff', () => {
  assert.equal(diditErasureRetryDelayMs(1), 30_000);
  assert.equal(diditErasureRetryDelayMs(2), 60_000);
  assert.equal(diditErasureRetryDelayMs(DIDIT_ERASURE_BACKOFF_CAP_ATTEMPT), 60 * 60_000);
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

test('Didit erasure deletes every listed session, verifies absence, then deletes the User entity', async () => {
  const vendorData = '123e4567-e89b-42d3-a456-426614174010';
  const sessionId = '123e4567-e89b-42d3-a456-426614174011';
  const job = {
    vendor_data: vendorData,
    instruction_id: `vow-account-erasure:${vendorData}`,
    attempts: 1,
    lease_token: '123e4567-e89b-42d3-a456-426614174099'
  };
  const env = {
    DIDIT_ENVIRONMENT: 'sandbox',
    DIDIT_SANDBOX_KEY_CONFIRMED: 'true',
    DIDIT_API_KEY: 'sandbox-api-key'
  };
  let listed = 0;
  const calls = [];
  const pool = {
    async query(sql, values) {
      calls.push(sql);
      if (sql.includes('WITH candidate AS')) return { rowCount: 1, rows: [job] };
      if (sql.includes('identity_verification_erasure_session_receipts')) {
        assert.ok(values?.length >= 2);
        if (sql.includes("SET status = 'provider_accepted'")) {
          assert.deepEqual(values, [vendorData, sessionId, 'deleted', true, true, false, 0]);
        }
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('identity_verification_erasure_user_receipts')) {
        assert.deepEqual(values, [vendorData, 1, job.instruction_id, 1]);
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes("SET status = 'completed'")) return { rowCount: 1, rows: [] };
      throw new Error('unexpected pool query');
    },
    async connect() {
      return {
        async query(sql) {
          if (sql.includes('pg_advisory_lock')) return { rowCount: 1, rows: [] };
          if (sql.includes('pg_advisory_unlock')) return { rowCount: 1, rows: [] };
          if (sql.includes('SELECT 1 FROM identity_verification_erasure_jobs')) {
            return { rowCount: 1, rows: [{ '?column?': 1 }] };
          }
          if (sql.includes('identity_verification_session_reservations')) {
            return { rowCount: 1, rows: [{ pending_create: false }] };
          }
          throw new Error('unexpected worker connection query');
        },
        release() {}
      };
    }
  };
  const fetchImpl = async (url, options) => {
    const parsed = new URL(url);
    calls.push(`${options.method} ${parsed.pathname}`);
    if (options.method === 'GET') {
      listed += 1;
      return {
        ok: true,
        json: async () => ({
          results: listed === 1
            ? [{ vendor_data: vendorData, session_id: sessionId }]
            : [],
          next: null
        })
      };
    }
    if (options.method === 'DELETE') {
      const body = JSON.parse(options.body);
      assert.equal(body.deletion_instruction, 'privacy_erasure');
      assert.equal(body.instruction_id, job.instruction_id);
      assert.equal(options.headers['Idempotency-Key'],
        `${job.instruction_id}:session:${sessionId}`);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          session_id: sessionId,
          face_retention_outcome: 'deleted',
          biometric_template_uuid: null,
          biometric_template_expires_at: null,
          deleted_child_verifications: 0
        })
      };
    }
    if (options.method === 'POST') {
      assert.deepEqual(JSON.parse(options.body), {
        vendor_data_list: [vendorData],
        retain_face_embeddings: false
      });
      assert.equal(options.headers['Idempotency-Key'], `${job.instruction_id}:user`);
      return { ok: true, status: 200, json: async () => ({ deleted: 1 }) };
    }
    throw new Error('unexpected Didit request');
  };
  const result = await processDiditErasureJobs({ pool, env, fetchImpl, limit: 1 });
  assert.deepEqual(result, {
    claimed: 1, completed: 1, continued: 0, deferred: 0, review: 0, leaseLost: 0
  });
  assert.equal(listed, 3, 'list before delete, verify session absence, and verify again after User deletion');
  assert.ok(calls.indexOf('DELETE /v3/session/' + sessionId + '/delete/') < calls.indexOf('POST /v3/users/delete/'));
});


test('Didit erasure defers while a fresh provider-session creation reservation is in flight', async () => {
  const vendorData = '123e4567-e89b-42d3-a456-426614174010';
  const job = {
    vendor_data: vendorData,
    instruction_id: `vow-account-erasure:${vendorData}`,
    attempts: 1,
    lease_token: '123e4567-e89b-42d3-a456-426614174099'
  };
  const poolCalls = [];
  const pool = {
    async query(sql, values) {
      poolCalls.push({ sql, values });
      if (sql.includes('WITH candidate AS')) return { rowCount: 1, rows: [job] };
      if (sql.includes("SET status = 'queued'")) return { rowCount: 1, rows: [] };
      throw new Error('unexpected pool query');
    },
    async connect() {
      return {
        async query(sql) {
          if (sql.includes('pg_advisory_lock') || sql.includes('pg_advisory_unlock')) {
            return { rowCount: 1, rows: [] };
          }
          if (sql.includes('SELECT 1 FROM identity_verification_erasure_jobs')) {
            return { rowCount: 1, rows: [{ '?column?': 1 }] };
          }
          if (sql.includes('identity_verification_session_reservations')) {
            return { rowCount: 1, rows: [{ pending_create: true }] };
          }
          throw new Error('unexpected worker connection query');
        },
        release() {}
      };
    }
  };
  const result = await processDiditErasureJobs({
    pool,
    limit: 1,
    fetchImpl: async () => { throw new Error('provider must not be called during the in-flight grace period'); }
  });
  assert.deepEqual(result, {
    claimed: 1, completed: 0, continued: 1, deferred: 0, review: 0, leaseLost: 0
  });
  assert.ok(poolCalls.some(call => call.sql.includes("SET status = 'queued'")));
});
