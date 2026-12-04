import { isDiditUuid } from './diditIdentity.js';

const DIDIT_API_BASE = 'https://verification.didit.me';
const MAX_SESSION_PAGES = 100;
const MAX_SESSIONS = 10_000;

export class DiditErasureError extends Error {
  constructor(code, { status = null, retryable = false, requiresReview = false } = {}) {
    super(code);
    this.name = 'DiditErasureError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.requiresReview = requiresReview;
  }
}

function assertConfigured(env) {
  const config = env ?? {};
  const environment = config.DIDIT_ENVIRONMENT;
  const confirmed = environment === 'sandbox'
    ? config.DIDIT_SANDBOX_KEY_CONFIRMED === 'true'
    : environment === 'live' && config.DIDIT_LIVE_KEY_CONFIRMED === 'true';
  if (!confirmed || typeof config.DIDIT_API_KEY !== 'string' || !config.DIDIT_API_KEY.trim()) {
    throw new DiditErasureError('didit_erasure_not_configured');
  }
  return config;
}

function validateInstructionId(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 255) {
    throw new TypeError('invalid_didit_erasure_instruction_id');
  }
  return value;
}

function validateIdempotencyKey(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 255) {
    throw new TypeError('invalid_didit_erasure_idempotency_key');
  }
  return value;
}

function safeNextUrl(value, vendorData) {
  if (typeof value !== 'string' || !value) {
    throw new DiditErasureError('didit_erasure_pagination_invalid');
  }
  let url;
  try { url = new URL(value); } catch {
    throw new DiditErasureError('didit_erasure_pagination_invalid');
  }
  const vendorDataValues = url.searchParams.getAll('vendor_data');
  if (url.protocol !== 'https:' || url.hostname !== 'verification.didit.me' ||
      url.port || url.username || url.password || url.hash ||
      url.pathname !== '/v3/sessions/' ||
      vendorDataValues.length !== 1 || vendorDataValues[0] !== vendorData) {
    throw new DiditErasureError('didit_erasure_pagination_untrusted');
  }
  return url;
}

async function providerFetch(fetchImpl, url, options, operation) {
  let response;
  try {
    response = await fetchImpl(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    throw new DiditErasureError('didit_erasure_provider_unavailable', { retryable: true });
  }
  return { response, operation };
}

/**
 * Reconcile every KYC session created by Vow for one exact vendor_data value.
 * Only session UUIDs are returned; provider PII and expiring media URLs are
 * intentionally discarded. Provider-supplied pagination URLs are allowlisted.
 */
export async function listDiditSessionsForErasure({
  vendorData, env = process.env, fetchImpl = fetch
} = {}) {
  env = assertConfigured(env);
  if (!isDiditUuid(vendorData)) throw new TypeError('invalid_didit_vendor_data');
  const url = new URL('/v3/sessions/', DIDIT_API_BASE);
  url.searchParams.set('vendor_data', vendorData);
  url.searchParams.set('limit', '100');
  const visited = new Set();
  const sessionIds = new Set();
  let next = url;
  for (let page = 0; next; page += 1) {
    if (page >= MAX_SESSION_PAGES || visited.has(next.toString())) {
      throw new DiditErasureError('didit_erasure_pagination_limit');
    }
    visited.add(next.toString());
    const { response } = await providerFetch(fetchImpl, next.toString(), {
      method: 'GET',
      headers: { 'x-api-key': env.DIDIT_API_KEY, Accept: 'application/json' }
    }, 'list_sessions');
    if (!response.ok) {
      throw new DiditErasureError('didit_erasure_list_sessions_failed', {
        status: response.status,
        retryable: response.status === 408 || response.status === 429 || response.status >= 500
      });
    }
    let body;
    try { body = await response.json(); } catch {
      throw new DiditErasureError('didit_erasure_list_response_invalid', { retryable: true });
    }
    if (!body || !Array.isArray(body.results) ||
        !(body.next === null || typeof body.next === 'string')) {
      throw new DiditErasureError('didit_erasure_list_response_invalid');
    }
    for (const row of body.results) {
      if (!row || row.vendor_data !== vendorData || !isDiditUuid(row.session_id)) {
        throw new DiditErasureError('didit_erasure_list_identity_mismatch');
      }
      sessionIds.add(row.session_id);
      if (sessionIds.size > MAX_SESSIONS) {
        throw new DiditErasureError('didit_erasure_session_limit');
      }
    }
    next = body.next === null ? null : safeNextUrl(body.next, vendorData);
  }
  return [...sessionIds].sort();
}

/**
 * Delete a Didit session under the explicit privacy-erasure instruction.
 * A 404 is not treated as proof by itself; callers must re-list vendor_data
 * before recording the absence as complete.
 */
export async function deleteDiditSessionForErasure({
  sessionId, instructionId, idempotencyKey, env = process.env, fetchImpl = fetch
} = {}) {
  env = assertConfigured(env);
  if (!isDiditUuid(sessionId)) throw new TypeError('invalid_didit_session_id');
  validateInstructionId(instructionId);
  validateIdempotencyKey(idempotencyKey);
  const { response } = await providerFetch(fetchImpl,
    `${DIDIT_API_BASE}/v3/session/${sessionId}/delete/`, {
      method: 'DELETE',
      headers: {
        'x-api-key': env.DIDIT_API_KEY,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Idempotency-Key': idempotencyKey
      },
      body: JSON.stringify({
        deletion_instruction: 'privacy_erasure',
        instruction_id: instructionId
      })
    }, 'delete_session');
  if (response.status === 404) return { alreadyAbsent: true, sessionId };
  if (!response.ok) {
    if (response.status === 409) {
      throw new DiditErasureError('didit_erasure_regulatory_hold', {
        status: response.status,
        requiresReview: true
      });
    }
    throw new DiditErasureError('didit_erasure_delete_session_failed', {
      status: response.status,
      retryable: response.status === 408 || response.status === 429 || response.status >= 500
    });
  }
  let body;
  try { body = await response.json(); } catch {
    throw new DiditErasureError('didit_erasure_delete_response_invalid', { retryable: true });
  }
  if (body?.session_id !== sessionId ||
      !['deleted', 'none', 'ineligible_no_vendor_user'].includes(body?.face_retention_outcome) ||
      !Object.prototype.hasOwnProperty.call(body, 'biometric_template_uuid') ||
      body.biometric_template_uuid !== null ||
      !Object.prototype.hasOwnProperty.call(body, 'biometric_template_expires_at') ||
      body.biometric_template_expires_at !== null ||
      (body?.deleted_child_verifications != null &&
        (!Number.isSafeInteger(body.deleted_child_verifications) || body.deleted_child_verifications < 0))) {
    throw new DiditErasureError('didit_erasure_delete_receipt_invalid');
  }
  return {
    alreadyAbsent: false,
    sessionId,
    faceRetentionOutcome: body.face_retention_outcome,
    biometricTemplateUuidIsNull: true,
    biometricTemplateExpiresAtIsNull: true,
    deletedChildVerifications: body.deleted_child_verifications ?? 0
  };
}

/**
 * Delete the Didit User entity after all of its sessions have been erased.
 * This endpoint does not delete sessions; callers must enforce that ordering.
 */
export async function deleteDiditUserForErasure({
  vendorData, idempotencyKey, env = process.env, fetchImpl = fetch
} = {}) {
  env = assertConfigured(env);
  if (!isDiditUuid(vendorData)) throw new TypeError('invalid_didit_vendor_data');
  validateIdempotencyKey(idempotencyKey);
  const { response } = await providerFetch(fetchImpl, `${DIDIT_API_BASE}/v3/users/delete/`, {
    method: 'POST',
    headers: {
      'x-api-key': env.DIDIT_API_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Idempotency-Key': idempotencyKey
    },
    body: JSON.stringify({ vendor_data_list: [vendorData], retain_face_embeddings: false })
  }, 'delete_user');
  if (!response.ok) {
    throw new DiditErasureError('didit_erasure_delete_user_failed', {
      status: response.status,
      retryable: response.status === 408 || response.status === 409 ||
        response.status === 429 || response.status >= 500
    });
  }
  let body;
  try { body = await response.json(); } catch {
    throw new DiditErasureError('didit_erasure_delete_user_response_invalid', { retryable: true });
  }
  if (!Number.isSafeInteger(body?.deleted) || body.deleted < 0 || body.deleted > 1) {
    throw new DiditErasureError('didit_erasure_delete_user_receipt_invalid');
  }
  return { deleted: body.deleted };
}
