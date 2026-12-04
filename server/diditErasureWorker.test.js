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
    instruction_id: `vow-account-erasure:${vendorData}:g1`,
    attempts: 1,
    deletion_generation: 1,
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
      if (sql.includes('SELECT deletion_generation, status, provider_response_received')) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT status, provider_response_received')) {
        assert.deepEqual(values, [vendorData, 1, sessionId, job.instruction_id]);
        return { rowCount: 1, rows: [{
          status: 'requested',
          provider_response_received: false,
          face_retention_outcome: null,
          biometric_template_uuid_is_null: null,
          biometric_template_expires_at_is_null: null
        }] };
      }
      if (sql.includes('didit_erasure_created_session_locators')) return { rowCount: 0, rows: [] };
      if (sql.includes('identity_verification_erasure_session_receipts')) {
        assert.ok(values?.length >= 2);
        if (sql.includes("SET status = 'provider_accepted'")) {
          assert.deepEqual(values, [vendorData, 1, sessionId, 'deleted', true, true, 0]);
        }
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('identity_verification_erasure_user_receipts')) {
        assert.deepEqual(values, [vendorData, 1, job.instruction_id, 1, 1]);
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
          if (sql.includes('didit_erasure_reservation_gate')) {
            return { rowCount: 1, rows: [{ pending_count: 0, has_recent_pending: false }] };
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
        `${job.instruction_id}:generation:${job.deletion_generation}:session:${sessionId}`);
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
      assert.equal(options.headers['Idempotency-Key'], `${job.instruction_id}:generation:${job.deletion_generation}:user`);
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


test('Didit worker deletes a created reservation locator even when provider listing lags', async () => {
  const vendorData = '123e4567-e89b-42d3-a456-426614174050';
  const sessionId = '123e4567-e89b-42d3-a456-426614174051';
  const job = {
    vendor_data: vendorData,
    instruction_id: `vow-account-erasure:${vendorData}:g1`,
    attempts: 1,
    deletion_generation: 1,
    lease_token: '123e4567-e89b-42d3-a456-426614174052'
  };
  let locatorCalls = 0;
  let deleteCalls = 0;
  let listCalls = 0;
  const pool = {
    async query(sql, values) {
      if (sql.includes('WITH candidate AS')) return { rowCount: 1, rows: [job] };
      if (sql.includes('didit_erasure_created_session_locators')) {
        locatorCalls += 1;
        return {
          rowCount: locatorCalls === 1 ? 1 : 0,
          rows: locatorCalls === 1 ? [{ provider_session_id: sessionId }] : []
        };
      }
      if (sql.includes('SELECT deletion_generation, status, provider_response_received')) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT status, provider_response_received')) {
        return { rowCount: 1, rows: [{
          status: 'requested',
          provider_response_received: false,
          face_retention_outcome: null,
          biometric_template_uuid_is_null: null,
          biometric_template_expires_at_is_null: null
        }] };
      }
      if (sql.includes('identity_verification_erasure_session_receipts')) return { rowCount: 1, rows: [] };
      if (sql.includes('identity_verification_erasure_user_receipts')) return { rowCount: 1, rows: [] };
      if (sql.includes("SET status = 'completed'")) return { rowCount: 1, rows: [] };
      throw new Error('unexpected locator-backed worker query');
    },
    async connect() {
      return {
        async query(sql) {
          if (sql.includes('pg_advisory_lock') || sql.includes('pg_advisory_unlock')) return { rowCount: 1, rows: [] };
          if (sql.includes('SELECT 1 FROM identity_verification_erasure_jobs')) return { rowCount: 1, rows: [{ '?column?': 1 }] };
          if (sql.includes('didit_erasure_reservation_gate')) return { rowCount: 1, rows: [{ pending_count: 0, has_recent_pending: false }] };
          throw new Error('unexpected locator-backed worker connection query');
        },
        release() {}
      };
    }
  };
  const fetchImpl = async (_url, options) => {
    if (options.method === 'GET') {
      listCalls += 1;
      return { ok: true, json: async () => ({ results: [], next: null }) };
    }
    if (options.method === 'DELETE') {
      deleteCalls += 1;
      assert.ok(new URL(_url).pathname.endsWith(`/v3/session/${sessionId}/delete/`));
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
    if (options.method === 'POST') return { ok: true, status: 200, json: async () => ({ deleted: 1 }) };
    throw new Error('unexpected locator-backed provider call');
  };
  const result = await processDiditErasureJobs({
    pool,
    limit: 1,
    env: { DIDIT_ENVIRONMENT: 'sandbox', DIDIT_SANDBOX_KEY_CONFIRMED: 'true', DIDIT_API_KEY: 'test-key' },
    fetchImpl
  });
  assert.deepEqual(result, {
    claimed: 1, completed: 1, continued: 0, deferred: 0, review: 0, leaseLost: 0
  });
  assert.equal(locatorCalls, 2);
  assert.equal(deleteCalls, 1);
  assert.equal(listCalls, 3);
});

test('Didit worker carries forward an accepted prior-generation receipt without repeating DELETE', async () => {
  const vendorData = '123e4567-e89b-42d3-a456-426614174060';
  const sessionId = '123e4567-e89b-42d3-a456-426614174061';
  const job = {
    vendor_data: vendorData,
    instruction_id: `vow-account-erasure:${vendorData}:g2`,
    attempts: 2,
    deletion_generation: 2,
    lease_token: '123e4567-e89b-42d3-a456-426614174062'
  };
  let locatorCalls = 0;
  let deleteCalls = 0;
  let listCalls = 0;
  const pool = {
    async query(sql) {
      if (sql.includes('WITH candidate AS')) return { rowCount: 1, rows: [job] };
      if (sql.includes('didit_erasure_created_session_locators')) {
        locatorCalls += 1;
        return { rowCount: locatorCalls === 1 ? 1 : 0,
          rows: locatorCalls === 1 ? [{ provider_session_id: sessionId }] : [] };
      }
      if (sql.includes('SELECT status, provider_response_received')) {
        return { rowCount: 1, rows: [{
          status: 'requested',
          provider_response_received: false,
          face_retention_outcome: null,
          biometric_template_uuid_is_null: null,
          biometric_template_expires_at_is_null: null,
          deleted_child_verifications: null
        }] };
      }
      if (sql.includes('SELECT deletion_generation, status, provider_response_received')) {
        return { rowCount: 1, rows: [{
          deletion_generation: 1,
          status: 'provider_accepted',
          provider_response_received: true,
          face_retention_outcome: 'deleted',
          biometric_template_uuid_is_null: true,
          biometric_template_expires_at_is_null: true,
          deleted_child_verifications: 0
        }] };
      }
      if (sql.includes("SET status = 'provider_accepted'")) return { rowCount: 1, rows: [] };
      if (sql.includes('identity_verification_erasure_session_receipts')) return { rowCount: 1, rows: [] };
      if (sql.includes('identity_verification_erasure_user_receipts')) return { rowCount: 1, rows: [] };
      if (sql.includes("SET status = 'completed'")) return { rowCount: 1, rows: [] };
      throw new Error('unexpected historical receipt query');
    },
    async connect() {
      return {
        async query(sql) {
          if (sql.includes('pg_advisory_lock') || sql.includes('pg_advisory_unlock')) return { rowCount: 1, rows: [] };
          if (sql.includes('SELECT 1 FROM identity_verification_erasure_jobs')) return { rowCount: 1, rows: [{ '?column?': 1 }] };
          if (sql.includes('didit_erasure_reservation_gate')) return { rowCount: 1, rows: [{ pending_count: 0, has_recent_pending: false }] };
          throw new Error('unexpected historical receipt connection query');
        },
        release() {}
      };
    }
  };
  const fetchImpl = async (_url, options) => {
    if (options.method === 'GET') {
      listCalls += 1;
      return { ok: true, json: async () => ({ results: [], next: null }) };
    }
    if (options.method === 'DELETE') {
      deleteCalls += 1;
      throw new Error('a prior accepted receipt must prevent duplicate DELETE');
    }
    if (options.method === 'POST') return { ok: true, status: 200, json: async () => ({ deleted: 1 }) };
    throw new Error('unexpected historical receipt provider call');
  };
  const result = await processDiditErasureJobs({
    pool,
    limit: 1,
    env: { DIDIT_ENVIRONMENT: 'sandbox', DIDIT_SANDBOX_KEY_CONFIRMED: 'true', DIDIT_API_KEY: 'test-key' },
    fetchImpl
  });
  assert.deepEqual(result, {
    claimed: 1, completed: 1, continued: 0, deferred: 0, review: 0, leaseLost: 0
  });
  assert.equal(locatorCalls, 2);
  assert.equal(deleteCalls, 0);
  assert.equal(listCalls, 3);
});

test('Didit worker does not repeat session DELETE after its no-template receipt is durable', async () => {
  const vendorData = '123e4567-e89b-42d3-a456-426614174030';
  const sessionId = '123e4567-e89b-42d3-a456-426614174031';
  const job = {
    vendor_data: vendorData,
    instruction_id: `vow-account-erasure:${vendorData}:g1`,
    attempts: 2,
    deletion_generation: 1,
    lease_token: '123e4567-e89b-42d3-a456-426614174032'
  };
  const poolCalls = [];
  const pool = {
    async query(sql, values) {
      poolCalls.push({ sql, values });
      if (sql.includes('WITH candidate AS')) return { rowCount: 1, rows: [job] };
      if (sql.includes('SELECT session_id') && sql.includes('identity_verification_erasure_session_receipts')) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT status, provider_response_received')) {
        return { rowCount: 1, rows: [{
          status: 'provider_accepted',
          provider_response_received: true,
          face_retention_outcome: 'deleted',
          biometric_template_uuid_is_null: true,
          biometric_template_expires_at_is_null: true
        }] };
      }
      if (sql.includes('didit_erasure_created_session_locators')) return { rowCount: 0, rows: [] };
      if (sql.includes('identity_verification_erasure_session_receipts')) {
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('identity_verification_erasure_user_receipts')) {
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes("SET status = 'completed'")) return { rowCount: 1, rows: [] };
      throw new Error('unexpected stale-list worker query');
    },
    async connect() {
      return {
        async query(sql) {
          if (sql.includes('pg_advisory_lock') || sql.includes('pg_advisory_unlock')) return { rowCount: 1, rows: [] };
          if (sql.includes('SELECT 1 FROM identity_verification_erasure_jobs')) return { rowCount: 1, rows: [{ '?column?': 1 }] };
          if (sql.includes('didit_erasure_reservation_gate')) return { rowCount: 1, rows: [{ pending_count: 0, has_recent_pending: false }] };
          throw new Error('unexpected stale-list worker connection query');
        },
        release() {}
      };
    }
  };
  let listCalls = 0;
  let deleteCalls = 0;
  const fetchImpl = async (_url, options) => {
    if (options.method === 'GET') {
      listCalls += 1;
      return {
        ok: true,
        json: async () => ({
          results: listCalls === 1 ? [{ vendor_data: vendorData, session_id: sessionId }] : [],
          next: null
        })
      };
    }
    if (options.method === 'DELETE') {
      deleteCalls += 1;
      throw new Error('a durable provider receipt makes another DELETE unnecessary');
    }
    if (options.method === 'POST') return { ok: true, status: 200, json: async () => ({ deleted: 1 }) };
    throw new Error('unexpected provider call');
  };
  const result = await processDiditErasureJobs({
    pool,
    limit: 1,
    env: { DIDIT_ENVIRONMENT: 'sandbox', DIDIT_SANDBOX_KEY_CONFIRMED: 'true', DIDIT_API_KEY: 'test-key' },
    fetchImpl
  });
  assert.deepEqual(result, {
    claimed: 1, completed: 1, continued: 0, deferred: 0, review: 0, leaseLost: 0
  });
  assert.equal(listCalls, 3);
  assert.equal(deleteCalls, 0);
});

test('Didit erasure defers while a fresh provider-session creation reservation is in flight', async () => {
  const vendorData = '123e4567-e89b-42d3-a456-426614174010';
  const job = {
    vendor_data: vendorData,
    instruction_id: `vow-account-erasure:${vendorData}:g1`,
    attempts: 1,
    deletion_generation: 1,
    lease_token: '123e4567-e89b-42d3-a456-426614174099'
  };
  const poolCalls = [];
  const pool = {
    async query(sql, values) {
      poolCalls.push({ sql, values });
      if (sql.includes('WITH candidate AS')) return { rowCount: 1, rows: [job] };
      if (sql.includes('SET status = $3')) {
        assert.deepEqual(values.slice(2), ['queued', true]);
        return { rowCount: 1, rows: [] };
      }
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
          if (sql.includes('didit_erasure_reservation_gate')) {
            return { rowCount: 1, rows: [{ pending_count: 1, has_recent_pending: true }] };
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
  assert.ok(poolCalls.some(call => call.sql.includes('SET status = $3') && call.values[2] === 'queued' && call.values[3] === true));
});


test('Didit worker moves stale ambiguous create reservations to review without deleting the User', async () => {
  const vendorData = '123e4567-e89b-42d3-a456-426614174040';
  const job = {
    vendor_data: vendorData,
    instruction_id: `vow-account-erasure:${vendorData}:g1`,
    attempts: 4,
    deletion_generation: 1,
    lease_token: '123e4567-e89b-42d3-a456-426614174041'
  };
  const poolCalls = [];
  const pool = {
    async query(sql, values) {
      poolCalls.push({ sql, values });
      if (sql.includes('WITH candidate AS')) return { rowCount: 1, rows: [job] };
      if (sql.includes('SET status = $3')) {
        assert.deepEqual(values.slice(2), ['review', false]);
        assert.match(sql, /didit_session_creation_reservation_ambiguous/);
        return { rowCount: 1, rows: [] };
      }
      throw new Error('unexpected stale-reservation query');
    },
    async connect() {
      return {
        async query(sql) {
          if (sql.includes('pg_advisory_lock') || sql.includes('pg_advisory_unlock')) return { rowCount: 1, rows: [] };
          if (sql.includes('SELECT 1 FROM identity_verification_erasure_jobs')) return { rowCount: 1, rows: [{ '?column?': 1 }] };
          if (sql.includes('didit_erasure_reservation_gate')) {
            return { rowCount: 1, rows: [{ pending_count: 1, has_recent_pending: false }] };
          }
          throw new Error('unexpected stale-reservation connection query');
        },
        release() {}
      };
    }
  };
  let providerCalls = 0;
  const result = await processDiditErasureJobs({
    pool,
    limit: 1,
    env: { DIDIT_ENVIRONMENT: 'sandbox', DIDIT_SANDBOX_KEY_CONFIRMED: 'true', DIDIT_API_KEY: 'test-key' },
    fetchImpl: async () => { providerCalls += 1; throw new Error('provider must not be called before reservation reconciliation'); }
  });
  assert.deepEqual(result, {
    claimed: 1, completed: 0, continued: 0, deferred: 0, review: 1, leaseLost: 0
  });
  assert.equal(providerCalls, 0);
});

test('an absent Didit session without its privacy-erasure receipt requires operator review', async () => {
  const vendorData = '123e4567-e89b-42d3-a456-426614174020';
  const sessionId = '123e4567-e89b-42d3-a456-426614174021';
  const leaseToken = '123e4567-e89b-42d3-a456-426614174022';
  const job = {
    vendor_data: vendorData,
    instruction_id: `vow-account-erasure:${vendorData}:g1`,
    attempts: 2,
    deletion_generation: 1,
    lease_token: leaseToken
  };
  let userDeleteCalled = false;
  const pool = {
    async query(sql, values) {
      if (sql.includes('WITH candidate AS')) return { rowCount: 1, rows: [job] };
      if (sql.includes('SELECT session_id') && sql.includes('identity_verification_erasure_session_receipts')) {
        return { rowCount: 1, rows: [{ session_id: sessionId }] };
      }
      if (sql.includes('SELECT deletion_generation, status, provider_response_received')) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT status, provider_response_received')) {
        return { rowCount: 1, rows: [{
          status: 'requested',
          provider_response_received: false,
          face_retention_outcome: null,
          biometric_template_uuid_is_null: null,
          biometric_template_expires_at_is_null: null
        }] };
      }
      if (sql.includes('SET status = $3')) {
        assert.deepEqual(values, [
          vendorData, leaseToken, 'review', diditErasureRetryDelayMs(2),
          'didit_erasure_session_absent_without_template_receipt'
        ]);
        return { rowCount: 1, rows: [] };
      }
      throw new Error('unexpected Didit review query');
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
          if (sql.includes('didit_erasure_reservation_gate')) {
            return { rowCount: 1, rows: [{ pending_count: 0, has_recent_pending: false }] };
          }
          throw new Error('unexpected Didit review connection query');
        },
        release() {}
      };
    }
  };
  const result = await processDiditErasureJobs({
    pool,
    limit: 1,
    env: { DIDIT_ENVIRONMENT: 'sandbox', DIDIT_API_KEY: 'test-key', DIDIT_SANDBOX_KEY_CONFIRMED: 'true' },
    fetchImpl: async (url, options) => {
      if (options.method === 'POST') {
        userDeleteCalled = true;
        return { ok: true, status: 200, json: async () => ({ deleted: 1 }) };
      }
      assert.equal(options.method, 'DELETE');
      assert.ok(new URL(url).pathname.endsWith(`/v3/session/${sessionId}/delete/`));
      return { ok: false, status: 404 };
    }
  });
  assert.deepEqual(result, {
    claimed: 1, completed: 0, continued: 0, deferred: 0, review: 1, leaseLost: 0
  });
  assert.equal(userDeleteCalled, false,
    'Didit User deletion must not run without a confirmed privacy_erasure receipt for every discovered session');
});
