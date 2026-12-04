import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { recordDiditSessionDuringErasure } from './diditErasureReservation.js';
import {
  DiditErasureError,
  listDiditSessionsForErasure,
  deleteDiditSessionForErasure,
  deleteDiditUserForErasure
} from './diditErasure.js';

const env = {
  DIDIT_ENVIRONMENT: 'sandbox',
  DIDIT_SANDBOX_KEY_CONFIRMED: 'true',
  DIDIT_API_KEY: 'sandbox-api-key',
  DIDIT_WORKFLOW_ID: '123e4567-e89b-42d3-a456-426614174000',
  DIDIT_APPLICATION_ID: '123e4567-e89b-42d3-a456-426614174001',
  DIDIT_WEBHOOK_SECRET: 'webhook-secret'
};
const userId = '123e4567-e89b-42d3-a456-426614174010';
const sessionA = '123e4567-e89b-42d3-a456-426614174011';
const sessionB = '123e4567-e89b-42d3-a456-426614174012';

test('Didit erasure listing follows only trusted pagination and returns session IDs, not PII', async () => {
  const requests = [];
  const sessions = await listDiditSessionsForErasure({
    vendorData: userId, env,
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (requests.length === 1) return {
        ok: true, json: async () => ({
          results: [{ vendor_data: userId, session_id: sessionB, full_name: 'must not escape' }],
          next: `https://verification.didit.me/v3/sessions/?vendor_data=${userId}&limit=100&offset=100`
        })
      };
      return {
        ok: true, json: async () => ({
          results: [{ vendor_data: userId, session_id: sessionA, email_address: 'private@example.invalid' }],
          next: null
        })
      };
    }
  });
  assert.deepEqual(sessions, [sessionA, sessionB]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.redirect, 'error');
  assert.equal(requests[0].options.headers['x-api-key'], env.DIDIT_API_KEY);
  assert.match(requests[0].url, /vendor_data=/);
  assert.equal(JSON.stringify(sessions).includes('must not escape'), false);
});

test('Didit erasure listing rejects provider-controlled off-host pagination', async () => {
  await assert.rejects(
    listDiditSessionsForErasure({
      vendorData: userId, env,
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          results: [],
          next: 'https://attacker.example/v3/sessions/?vendor_data=' + userId
        })
      })
    }),
    error => error instanceof DiditErasureError && error.code === 'didit_erasure_pagination_untrusted'
  );
});

test('Didit erasure pagination rejects duplicate vendor_data parameters', async () => {
  await assert.rejects(
    listDiditSessionsForErasure({
      vendorData: userId, env,
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          results: [],
          next: `https://verification.didit.me/v3/sessions/?vendor_data=${userId}&vendor_data=123e4567-e89b-42d3-a456-426614174099`
        })
      })
    }),
    error => error instanceof DiditErasureError && error.code === 'didit_erasure_pagination_untrusted'
  );
});

test('Didit erasure treats explicit null configuration as a closed configuration error', async () => {
  await assert.rejects(
    listDiditSessionsForErasure({ vendorData: userId, env: null }),
    error => error instanceof DiditErasureError && error.code === 'didit_erasure_not_configured'
  );
});

test('Didit erasure listing rejects rows for another vendor_data', async () => {
  await assert.rejects(
    listDiditSessionsForErasure({
      vendorData: userId, env,
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          results: [{ vendor_data: '123e4567-e89b-42d3-a456-426614174099', session_id: sessionA }],
          next: null
        })
      })
    }),
    error => error instanceof DiditErasureError && error.code === 'didit_erasure_list_identity_mismatch'
  );
});

test('Didit session deletion always requests privacy_erasure and validates the provider receipt', async () => {
  let request;
  const result = await deleteDiditSessionForErasure({
    sessionId: sessionA, instructionId: 'account-erasure:operation-1:' + sessionA,
    idempotencyKey: 'didit-session-erasure:' + sessionA, env,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return {
        ok: true, status: 200,
        json: async () => ({
          session_id: sessionA,
          face_retention_outcome: 'deleted',
          biometric_template_uuid: null,
          biometric_template_expires_at: null,
          deleted_child_verifications: 0
        })
      };
    }
  });
  assert.equal(request.url, `https://verification.didit.me/v3/session/${sessionA}/delete/`);
  assert.equal(request.options.method, 'DELETE');
  assert.deepEqual(JSON.parse(request.options.body), {
    deletion_instruction: 'privacy_erasure',
    instruction_id: 'account-erasure:operation-1:' + sessionA
  });
  assert.equal(request.options.headers['Idempotency-Key'], 'didit-session-erasure:' + sessionA);
  assert.deepEqual(result, {
    alreadyAbsent: false, sessionId: sessionA,
    faceRetentionOutcome: 'deleted', biometricTemplateUuidIsNull: true,
    biometricTemplateExpiresAtIsNull: true, deletedChildVerifications: 0
  });
});

test('Didit privacy erasure accepts documented no-linked-User outcome only with null template evidence', async () => {
  const result = await deleteDiditSessionForErasure({
    sessionId: sessionA,
    instructionId: 'ticket-no-linked-user',
    idempotencyKey: 'key-no-linked-user',
    env,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        session_id: sessionA,
        face_retention_outcome: 'ineligible_no_vendor_user',
        biometric_template_uuid: null,
        biometric_template_expires_at: null,
        deleted_child_verifications: 0
      })
    })
  });
  assert.equal(result.faceRetentionOutcome, 'ineligible_no_vendor_user');
  assert.equal(result.biometricTemplateUuidIsNull, true);
  assert.equal(result.biometricTemplateExpiresAtIsNull, true);
});

test('Didit session deletion rejects a receipt with an inconsistent biometric expiry', async () => {
  await assert.rejects(
    deleteDiditSessionForErasure({
      sessionId: sessionA, instructionId: 'ticket-expiry',
      idempotencyKey: 'key-expiry', env,
      fetchImpl: async () => ({
        ok: true, status: 200,
        json: async () => ({
          session_id: sessionA,
          face_retention_outcome: 'deleted',
          biometric_template_uuid: null,
          biometric_template_expires_at: '2027-01-01T00:00:00Z',
          deleted_child_verifications: 0
        })
      })
    }),
    error => error instanceof DiditErasureError &&
      error.code === 'didit_erasure_delete_receipt_invalid'
  );
});

test('Didit session deletion rejects any retained biometric outcome', async () => {
  await assert.rejects(
    deleteDiditSessionForErasure({
      sessionId: sessionA, instructionId: 'ticket-1', idempotencyKey: 'key-1', env,
      fetchImpl: async () => ({
        ok: true, status: 200,
        json: async () => ({
          session_id: sessionA,
          face_retention_outcome: 'retained_with_user',
          biometric_template_uuid: sessionB
        })
      })
    }),
    error => error instanceof DiditErasureError && error.code === 'didit_erasure_delete_receipt_invalid'
  );
});

test('Didit session deletion rejects a receipt that omits biometric expiry evidence', async () => {
  await assert.rejects(
    deleteDiditSessionForErasure({
      sessionId: sessionA, instructionId: 'ticket-no-expiry',
      idempotencyKey: 'key-no-expiry', env,
      fetchImpl: async () => ({
        ok: true, status: 200,
        json: async () => ({
          session_id: sessionA,
          face_retention_outcome: 'deleted',
          biometric_template_uuid: null,
          deleted_child_verifications: 0
        })
      })
    }),
    error => error instanceof DiditErasureError &&
      error.code === 'didit_erasure_delete_receipt_invalid'
  );
});

test('Didit session deletion rejects a success receipt that omits biometric_template_uuid', async () => {
  await assert.rejects(
    deleteDiditSessionForErasure({
      sessionId: sessionA, instructionId: 'ticket-missing-template-field',
      idempotencyKey: 'key-missing-template-field', env,
      fetchImpl: async () => ({
        ok: true, status: 200,
        json: async () => ({
          session_id: sessionA,
          face_retention_outcome: 'deleted',
          deleted_child_verifications: 0
        })
      })
    }),
    error => error instanceof DiditErasureError &&
      error.code === 'didit_erasure_delete_receipt_invalid'
  );
});

test('Didit regulatory-report conflict is a non-retryable manual-review hold', async () => {
  await assert.rejects(
    deleteDiditSessionForErasure({
      sessionId: sessionA, instructionId: 'ticket-409', idempotencyKey: 'key-409', env,
      fetchImpl: async () => ({ ok: false, status: 409 })
    }),
    error => error instanceof DiditErasureError &&
      error.code === 'didit_erasure_regulatory_hold' &&
      error.status === 409 &&
      error.requiresReview === true &&
      error.retryable === false
  );
});

test('Didit session 404 remains a reconciliation result, not an assumed receipt', async () => {
  const result = await deleteDiditSessionForErasure({
    sessionId: sessionA, instructionId: 'ticket-1', idempotencyKey: 'key-1', env,
    fetchImpl: async () => ({ ok: false, status: 404 })
  });
  assert.deepEqual(result, { alreadyAbsent: true, sessionId: sessionA });
});

test('Didit session 503 is retryable and user deletion is separate', async () => {
  await assert.rejects(
    deleteDiditSessionForErasure({
      sessionId: sessionA, instructionId: 'ticket-1', idempotencyKey: 'key-1', env,
      fetchImpl: async () => ({ ok: false, status: 503 })
    }),
    error => error instanceof DiditErasureError && error.retryable === true && error.status === 503
  );
  let request;
  const result = await deleteDiditUserForErasure({
    vendorData: userId, idempotencyKey: 'didit-user-erasure:' + userId, env,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, status: 200, json: async () => ({ deleted: 1 }) };
    }
  });
  assert.equal(request.url, 'https://verification.didit.me/v3/users/delete/');
  assert.equal(request.options.method, 'POST');
  assert.deepEqual(JSON.parse(request.options.body), {
    vendor_data_list: [userId], retain_face_embeddings: false
  });
  assert.deepEqual(result, { deleted: 1 });
});

test('Didit erasure needs only an explicitly confirmed API key, not webhook configuration', async () => {
  const erasureOnlyEnv = {
    DIDIT_ENVIRONMENT: 'sandbox',
    DIDIT_SANDBOX_KEY_CONFIRMED: 'true',
    DIDIT_API_KEY: 'sandbox-api-key'
  };
  const result = await listDiditSessionsForErasure({
    vendorData: userId, env: erasureOnlyEnv,
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: [], next: null }) })
  });
  assert.deepEqual(result, []);
});

test('Didit erasure refuses unconfirmed or malformed configuration and identifiers', async () => {
  await assert.rejects(
    listDiditSessionsForErasure({ vendorData: userId, env: { ...env, DIDIT_SANDBOX_KEY_CONFIRMED: 'false' } }),
    error => error instanceof DiditErasureError && error.code === 'didit_erasure_not_configured'
  );
  await assert.rejects(
    listDiditSessionsForErasure({ vendorData: 'not-a-uuid', env }),
    /invalid_didit_vendor_data/
  );
  await assert.rejects(
    deleteDiditSessionForErasure({
      sessionId: sessionA, instructionId: '', idempotencyKey: 'key-1', env
    }),
    /invalid_didit_erasure_instruction_id/
  );
});

test('late Didit session is durably linked before reopening a completed erasure generation', async () => {
  const reservationId = '123e4567-e89b-42d3-a456-426614174020';
  const sessionId = '123e4567-e89b-42d3-a456-426614174021';
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.includes('UPDATE identity_verification_session_reservations')) {
        return { rowCount: 1, rows: [{ id: reservationId }] };
      }
      if (sql.includes('reopen_identity_verification_erasure_job_for_late_session')) {
        return { rowCount: 1, rows: [{ reopen_identity_verification_erasure_job_for_late_session: true }] };
      }
      throw new Error('unexpected late-session persistence query');
    }
  };
  assert.equal(await recordDiditSessionDuringErasure(client, {
    reservationId, userId, environment: 'sandbox', sessionId
  }), true);
  assert.equal(calls.length, 2);
  assert.match(calls[0].sql, /status = 'created'/);
  assert.match(calls[0].sql, /provider_confirmed_at = statement_timestamp\(\)/);
  assert.deepEqual(calls[0].values, [reservationId, sessionId, userId, 'sandbox']);
  assert.match(calls[1].sql, /reopen_identity_verification_erasure_job_for_late_session/);
  assert.deepEqual(calls[1].values, [userId]);
});

test('late Didit session persistence is idempotent and rejects a conflicting locator', async () => {
  const reservationId = '123e4567-e89b-42d3-a456-426614174020';
  const sessionId = '123e4567-e89b-42d3-a456-426614174021';
  const otherSessionId = '123e4567-e89b-42d3-a456-426614174022';
  let reopenCalls = 0;
  const sameSessionClient = {
    async query(sql) {
      if (sql.includes('UPDATE identity_verification_session_reservations')) return { rowCount: 0, rows: [] };
      if (sql.includes('SELECT status, provider_session_id')) {
        return { rowCount: 1, rows: [{ status: 'created', provider_session_id: sessionId }] };
      }
      if (sql.includes('reopen_identity_verification_erasure_job_for_late_session')) {
        reopenCalls += 1;
        return { rowCount: 1, rows: [] };
      }
      throw new Error('unexpected idempotent late-session query');
    }
  };
  assert.equal(await recordDiditSessionDuringErasure(sameSessionClient, {
    reservationId, userId, environment: 'sandbox', sessionId
  }), true);
  assert.equal(reopenCalls, 1);

  const conflictingClient = {
    async query(sql) {
      if (sql.includes('UPDATE identity_verification_session_reservations')) return { rowCount: 0, rows: [] };
      if (sql.includes('SELECT status, provider_session_id')) {
        return { rowCount: 1, rows: [{ status: 'created', provider_session_id: otherSessionId }] };
      }
      throw new Error('a conflicting locator must not reopen erasure');
    }
  };
  assert.equal(await recordDiditSessionDuringErasure(conflictingClient, {
    reservationId, userId, environment: 'sandbox', sessionId
  }), false);
});

test('Didit account-creation race path records the late session before returning erasure pending', async () => {
  const api = await readFile(new URL('./index.js', import.meta.url), 'utf8');
  const branch = api.split('if (erasureJob.rowCount) {')[1]?.split("return 'erasure_pending';")[0] || '';
  assert.match(branch, /recordDiditSessionDuringErasure\(client/);
  assert.match(branch, /reservationId: reservation\.id/);
  assert.match(branch, /sessionId: session\.sessionId/);
  assert.doesNotMatch(branch, /INSERT INTO identity_verifications/);
});
