import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { applyPrivateMediaPrivacyRecoveryEvent } from './privacyRecoveryMediaExecutor.js';

const event = {
  ledger_sequence: '42',
  event_id: '123e4567-e89b-42d3-a456-426614174000',
  schema_version: 1,
  event_type: 'private_photo_erasure_requested',
  subject_ref: 'a'.repeat(64),
  resource_ref: 'b'.repeat(64),
  occurred_at: new Date('2026-11-14T08:00:00.000Z'),
  received_at: new Date('2026-11-14T08:00:01.000Z')
};
const digest = createHash('sha256').update(JSON.stringify([
  '42', event.event_id, '1', event.event_type, event.subject_ref, event.resource_ref,
  event.occurred_at.toISOString(), event.received_at.toISOString()
])).digest('hex');
const isolatedEnv = { NODE_ENV: 'test', PRIVACY_RECOVERY_RESTORE_ISOLATED: 'true', PRIVACY_RECOVERY_RESTORE_DATABASE_NAME: 'vow_restore_test', PRIVACY_RECOVERY_RESTORE_DATABASE_ROLE: 'vow_restore_replay_test', PRIVACY_RECOVERY_RESTORE_CONFIRMATION: 'ISOLATED_RESTORE_ONLY' };

const mapping = {
  sequence: '42',
  eventId: event.event_id,
  eventType: event.event_type,
  status: 'subject_unmatched',
  subjectUserId: null,
  resourceId: null
};

function fakePool({ receipt = null, failOnEventRead = false, rollbackFailure = null, beginFailure = null, commitFailure = null } = {}) {
  const calls = [];
  let releasedWith;
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql === 'ROLLBACK' && rollbackFailure) throw rollbackFailure;
      if (sql === 'BEGIN' && beginFailure) throw beginFailure;
      if (sql === 'COMMIT' && commitFailure) throw commitFailure;
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' ||
          sql.includes('pg_advisory_xact_lock') ||
          sql.includes("set_config('app.privacy_recovery_replay_event_id'")) {
        return { rowCount: null, rows: [] };
      }
      if (sql.includes('SELECT current_database() AS database_name')) return { rowCount: 1, rows: [{ database_name: 'vow_restore_test', database_role: 'vow_restore_replay_test' }] };
      if (sql.includes('FROM pg_roles r')) return { rows: [{ rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false, rolcanlogin: true, has_role_memberships: false, has_relation_write_outside_allowlist: false, has_unsafe_relation_privileges: false, has_sequence_write_outside_allowlist: false, has_sequence_update_privileges: false, owns_relations: false, has_relation_write_privileges: false, has_column_write_privileges: false, has_sequence_write_privileges: false, has_schema_create_privileges: false, has_security_definer_execute_privileges: false, has_database_create_privilege: false, has_database_temp_privilege: false, has_existing_temp_schema: false }], rowCount: 1 };
      if (sql.includes('FROM privacy_recovery_replay_receipts')) {
        return { rowCount: receipt ? 1 : 0, rows: receipt ? [receipt] : [] };
      }
      if (sql.includes('FROM privacy_recovery_events')) {
        if (failOnEventRead) throw new Error('privacy_recovery_staged_event_read_failed');
        return { rowCount: 1, rows: [event] };
      }
      throw new Error('unexpected_query:' + sql);
    },
    release(error) { calls.push({ sql: 'RELEASE', error }); releasedWith = error; }
  };
  return { pool: { async connect() { return client; } }, calls, get releasedWith() { return releasedWith; } };
}

test('exact replay receipt is idempotent and checked before requiring a resource mapping', async () => {
  const receipt = {
    ledger_sequence: '42',
    event_id: event.event_id,
    event_digest: digest,
    event_type: event.event_type,
    outcome_code: 'photo_erasure_queued'
  };
  const { pool, calls } = fakePool({ receipt });
  const result = await applyPrivateMediaPrivacyRecoveryEvent({ pool, mapping, env: isolatedEnv, pseudonymKey: 'x'.repeat(32) });
  assert.deepEqual(result, { applied: false, alreadyApplied: true, outcome: 'photo_erasure_queued' });
  assert.equal(calls.filter(call => call.sql === 'COMMIT').length, 1);
  assert.equal(calls.some(call => call.sql === 'ROLLBACK'), false);
  assert.equal(calls.filter(call => call.sql.includes('pg_advisory_xact_lock')).length, 2);
  assert.equal(calls.some(call => call.sql.includes('FROM privacy_recovery_replay_receipts') && call.sql.includes('FOR UPDATE')), false);
  assert.equal(calls.some(call => call.sql.includes('FROM privacy_recovery_events') && call.sql.includes('FOR SHARE')), false);
});

test('conflicting receipt identity or digest fails closed and rolls back', async () => {
  const receipt = {
    ledger_sequence: '42',
    event_id: event.event_id,
    event_digest: 'c'.repeat(64),
    event_type: event.event_type,
    outcome_code: 'photo_erasure_queued'
  };
  const { pool, calls } = fakePool({ receipt });
  await assert.rejects(
    applyPrivateMediaPrivacyRecoveryEvent({ pool, mapping, env: isolatedEnv, pseudonymKey: 'x'.repeat(32) }),
    /privacy_recovery_replay_receipt_conflict/
  );
  assert.equal(calls.filter(call => call.sql === 'ROLLBACK').length, 1);
  assert.equal(calls.some(call => call.sql === 'COMMIT'), false);
});

test('executor destroys pooled client when rollback fails after a staging read error', async () => {
  const rollbackFailure = new Error('rollback connection lost');
  const fixture = fakePool({ failOnEventRead: true, rollbackFailure });
  await assert.rejects(
    applyPrivateMediaPrivacyRecoveryEvent({
      pool: fixture.pool, mapping, env: isolatedEnv, pseudonymKey: 'x'.repeat(32)
    }),
    /privacy_recovery_staged_event_read_failed/
  );
  assert.equal(fixture.calls.some(call => call.sql === 'ROLLBACK'), true);
  assert.equal(fixture.releasedWith, rollbackFailure,
    'failed rollback must destroy the pooled client');
});

test('unresolved mapping without a receipt is rejected before any domain mutation', async () => {
  const { pool, calls } = fakePool();
  await assert.rejects(
    applyPrivateMediaPrivacyRecoveryEvent({ pool, mapping, env: isolatedEnv, pseudonymKey: 'x'.repeat(32) }),
    /privacy_recovery_mapping_unresolved/
  );
  assert.equal(calls.filter(call => call.sql === 'ROLLBACK').length, 1);
  assert.equal(calls.some(call => call.sql.includes('INSERT INTO private_photo_purge_queue')), false);
  assert.equal(calls.some(call => call.sql.includes('DELETE FROM photo_assets')), false);
});

test('executor replays gift address draft consent withdrawal under recipient and pair locks', async () => {
  const { createHmac } = await import('node:crypto');
  const userId = '123e4567-e89b-42d3-a456-426614174010';
  const senderId = '123e4567-e89b-42d3-a456-426614174011';
  const orderId = '123e4567-e89b-42d3-a456-426614174012';
  const eventId = '123e4567-e89b-42d3-a456-426614174013';
  const key = 'gift-replay-test-key-material-that-is-long-enough';
  const hmac = value => createHmac('sha256', key).update(value, 'utf8').digest('hex');
  const giftEvent = {
    ledger_sequence: '77', event_id: eventId, schema_version: 1,
    event_type: 'gift_address_draft_consent_withdrawn',
    subject_ref: hmac(userId), resource_ref: hmac(orderId),
    occurred_at: new Date('2026-11-14T08:00:00.000Z'),
    received_at: new Date('2026-11-14T08:00:01.000Z')
  };
  const giftDigest = createHash('sha256').update(JSON.stringify([
    '77', eventId, '1', giftEvent.event_type, giftEvent.subject_ref,
    giftEvent.resource_ref, giftEvent.occurred_at.toISOString(),
    giftEvent.received_at.toISOString()
  ])).digest('hex');
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' ||
          sql.includes('pg_advisory_xact_lock') ||
          sql.includes("set_config('app.privacy_recovery_replay_event_id'")) {
        return { rowCount: null, rows: [] };
      }
      if (sql.includes('SELECT current_database() AS database_name')) return { rowCount: 1, rows: [{ database_name: 'vow_restore_test', database_role: 'vow_restore_replay_test' }] };
      if (sql.includes('FROM pg_roles r')) return { rowCount: 1, rows: [{
        rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false,
        rolbypassrls: false, rolcanlogin: true, has_role_memberships: false,
        has_relation_write_outside_allowlist: false, has_unsafe_relation_privileges: false,
        has_sequence_write_outside_allowlist: false, has_sequence_update_privileges: false,
        owns_relations: false, has_relation_write_privileges: false, has_column_write_privileges: false,
        has_sequence_write_privileges: false, has_schema_create_privileges: false, has_security_definer_execute_privileges: false,
        has_database_create_privilege: false, has_database_temp_privilege: false, has_existing_temp_schema: false
      }] };
      if (sql.includes('FROM privacy_recovery_replay_receipts')) return { rowCount: 0, rows: [] };
      if (sql.includes('FROM privacy_recovery_events')) return { rowCount: 1, rows: [giftEvent] };
      if (sql.includes('FROM gift_delivery_orders') && sql.includes('status, payment_status')) {
        return { rowCount: 1, rows: [{
          id: orderId, sender_id: senderId, recipient_id: userId,
          status: 'recipient_accepted', payment_status: 'not_started',
          consent_withdrawn_at: null, dispatched_at: null
        }] };
      }
      if (sql.includes('FROM gift_delivery_orders')) return { rowCount: 1, rows: [{ sender_id: senderId, recipient_id: userId }] };
      if (sql === 'SELECT id FROM users WHERE id = $1') return { rowCount: 1, rows: [{ id: userId }] };
      if (sql.includes('FROM gift_address_draft_consent_events')) return { rowCount: 1, rows: [{ action: 'granted', consent_version: 1 }] };
      if (sql.includes('DELETE FROM gift_address_drafts')) return { rowCount: 1, rows: [] };
      if (sql.includes('INSERT INTO gift_address_draft_consent_events')) return { rowCount: 1, rows: [] };
      if (sql.includes('INSERT INTO privacy_recovery_replay_receipts')) return { rowCount: 1, rows: [] };
      if (sql.includes('INSERT INTO privacy_recovery_replay_effects')) return { rowCount: 1, rows: [] };
      throw new Error('unexpected_query:' + sql);
    },
    release() {}
  };
  const result = await applyPrivateMediaPrivacyRecoveryEvent({
    pool: { async connect() { return client; } },
    mapping: {
      sequence: '77', eventId, eventType: giftEvent.event_type,
      status: 'matched', subjectUserId: userId, resourceId: orderId
    },
    env: isolatedEnv,
    pseudonymKey: key
  });
  assert.deepEqual(result, {
    applied: true, alreadyApplied: false,
    outcome: 'gift_address_draft_consent_withdrawn'
  });
  assert.equal(calls.some(call => call.sql.includes('gift-safety-user:')), true);
  assert.equal(calls.some(call => call.sql.includes('gift-safety:')), true);
  assert.equal(calls.some(call => call.sql.includes('DELETE FROM gift_address_drafts')), true);
  assert.equal(calls.some(call => call.sql.includes('INSERT INTO gift_address_draft_consent_events')), true);
  assert.equal(calls.some(call => call.sql.includes('INSERT INTO privacy_recovery_replay_receipts')), true);
  const replayContext = calls.find(call => call.sql.includes("set_config('app.privacy_recovery_replay_event_id'"));
  assert.deepEqual(replayContext?.params, [eventId, userId, orderId]);
  const consentWithdrawal = calls.find(call => call.sql.includes('INSERT INTO gift_address_draft_consent_events'));
  assert.equal(consentWithdrawal?.params?.[3], null,
    'replay must preserve the original unknown actor instead of attributing the withdrawal to the recipient');

});

test('executor rejects event types outside the private-media allowlist', async () => {
  await assert.rejects(
    applyPrivateMediaPrivacyRecoveryEvent({
      pool: { async connect() { throw new Error('must_not_connect'); } },
      mapping: { ...mapping, eventType: 'account_erasure_requested' },
      env: isolatedEnv,
      pseudonymKey: 'x'.repeat(32)
    }),
    /privacy_recovery_media_executor_input_invalid/
  );
});


test('executor replays gift order consent withdrawal, clears vault access and preserves inactive payment state', async () => {
  const { createHmac } = await import('node:crypto');
  const recipientId = '123e4567-e89b-42d3-a456-426614174020';
  const senderId = '123e4567-e89b-42d3-a456-426614174021';
  const orderId = '123e4567-e89b-42d3-a456-426614174022';
  const eventId = '123e4567-e89b-42d3-a456-426614174023';
  const key = 'gift-order-replay-test-key-material-that-is-long-enough';
  const hmac = value => createHmac('sha256', key).update(value, 'utf8').digest('hex');
  const occurredAt = new Date('2026-11-14T08:00:00.000Z');
  const giftEvent = {
    ledger_sequence: '78', event_id: eventId, schema_version: 1,
    event_type: 'gift_order_consent_withdrawn',
    subject_ref: hmac(recipientId), resource_ref: hmac(orderId),
    occurred_at: occurredAt, received_at: new Date('2026-11-14T08:00:01.000Z')
  };
  const giftDigest = createHash('sha256').update(JSON.stringify([
    '78', eventId, '1', giftEvent.event_type, giftEvent.subject_ref,
    giftEvent.resource_ref, occurredAt.toISOString(), giftEvent.received_at.toISOString()
  ])).digest('hex');
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' ||
          sql.includes('pg_advisory_xact_lock') ||
          sql.includes("set_config('app.privacy_recovery_replay_event_id'")) return { rowCount: null, rows: [] };
      if (sql.includes('SELECT current_database() AS database_name')) return { rowCount: 1, rows: [{
        database_name: 'vow_restore_test', database_role: 'vow_restore_replay_test'
      }] };
      if (sql.includes('FROM pg_roles r')) return { rowCount: 1, rows: [{
        rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false,
        rolbypassrls: false, rolcanlogin: true, has_role_memberships: false,
        has_relation_write_outside_allowlist: false, has_unsafe_relation_privileges: false,
        has_sequence_write_outside_allowlist: false, has_sequence_update_privileges: false,
        owns_relations: false, has_relation_write_privileges: false, has_column_write_privileges: false,
        has_sequence_write_privileges: false, has_schema_create_privileges: false, has_security_definer_execute_privileges: false,
        has_database_create_privilege: false, has_database_temp_privilege: false, has_existing_temp_schema: false
      }] };
      if (sql.includes('FROM privacy_recovery_replay_receipts')) return { rowCount: 0, rows: [] };
      if (sql.includes('FROM privacy_recovery_events')) return { rowCount: 1, rows: [giftEvent] };
      if (sql.includes('FROM gift_delivery_orders') && sql.includes('sender_id, recipient_id') &&
          !sql.includes('status, payment_status')) {
        return { rowCount: 1, rows: [{ sender_id: senderId, recipient_id: recipientId }] };
      }
      if (sql === 'SELECT id FROM users WHERE id = $1') return { rowCount: 1, rows: [{ id: recipientId }] };
      if (sql.includes('FROM gift_delivery_orders') && sql.includes('status, payment_status')) {
        return { rowCount: 1, rows: [{
          id: orderId, sender_id: senderId, recipient_id: recipientId,
          status: 'address_verified', payment_status: 'voided',
          consent_withdrawn_at: null, dispatched_at: null
        }] };
      }
      if (sql.includes('UPDATE gift_delivery_orders')) return { rowCount: 1, rows: [{ id: orderId }] };
      if (sql.includes('DELETE FROM gift_address_vault_entries')) {
        return { rowCount: 1, rows: [{ vault_ref: 'opaque-vault-ref' }] };
      }
      if (sql.includes('INSERT INTO gift_address_vault_access_events')) return { rowCount: 1, rows: [] };
      if (sql.includes('INSERT INTO gift_delivery_order_events')) return { rowCount: 1, rows: [] };
      if (sql.includes('INSERT INTO privacy_recovery_replay_receipts')) return { rowCount: 1, rows: [] };
      if (sql.includes('INSERT INTO privacy_recovery_replay_effects')) return { rowCount: 1, rows: [] };
      throw new Error('unexpected_query:' + sql);
    },
    release() {}
  };
  const result = await applyPrivateMediaPrivacyRecoveryEvent({
    pool: { async connect() { return client; } },
    mapping: {
      sequence: '78', eventId, eventType: giftEvent.event_type,
      status: 'matched', subjectUserId: recipientId, resourceId: orderId
    },
    env: isolatedEnv,
    pseudonymKey: key
  });
  assert.deepEqual(result, {
    applied: true, alreadyApplied: false,
    outcome: 'gift_order_consent_withdrawn'
  });
  const updated = calls.find(call => call.sql.includes('UPDATE gift_delivery_orders'));
  assert.deepEqual(updated.params, [orderId, recipientId, occurredAt]);
  const replayContext = calls.find(call => call.sql.includes("set_config('app.privacy_recovery_replay_event_id'"));
  assert.deepEqual(replayContext?.params, [eventId, recipientId, orderId]);
  assert.ok(calls.some(call => call.sql.includes('DELETE FROM gift_address_vault_entries')));
  assert.ok(calls.some(call => call.sql.includes('INSERT INTO gift_address_vault_access_events')));
  const audit = calls.find(call => call.sql.includes('INSERT INTO gift_delivery_order_events'));
  assert.deepEqual(audit.params, [orderId, recipientId, 'address_verified', occurredAt]);
  assert.ok(calls.some(call => call.sql.includes('INSERT INTO privacy_recovery_replay_receipts')));
});

test('executor refuses gift order consent replay when payment is active or uncertain', async () => {
  const { createHmac } = await import('node:crypto');
  const recipientId = '123e4567-e89b-42d3-a456-426614174030';
  const senderId = '123e4567-e89b-42d3-a456-426614174031';
  const orderId = '123e4567-e89b-42d3-a456-426614174032';
  const eventId = '123e4567-e89b-42d3-a456-426614174033';
  const key = 'gift-order-replay-test-key-material-that-is-long-enough';
  const hmac = value => createHmac('sha256', key).update(value, 'utf8').digest('hex');
  const giftEvent = {
    ledger_sequence: '79', event_id: eventId, schema_version: 1,
    event_type: 'gift_order_consent_withdrawn',
    subject_ref: hmac(recipientId), resource_ref: hmac(orderId),
    occurred_at: new Date('2026-11-14T08:00:00.000Z'),
    received_at: new Date('2026-11-14T08:00:01.000Z')
  };
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' ||
          sql.includes('pg_advisory_xact_lock')) return { rowCount: null, rows: [] };
      if (sql.includes('SELECT current_database() AS database_name')) return { rowCount: 1, rows: [{
        database_name: 'vow_restore_test', database_role: 'vow_restore_replay_test'
      }] };
      if (sql.includes('FROM pg_roles r')) return { rowCount: 1, rows: [{
        rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false,
        rolbypassrls: false, rolcanlogin: true, has_role_memberships: false,
        has_relation_write_outside_allowlist: false, has_unsafe_relation_privileges: false,
        has_sequence_write_outside_allowlist: false, has_sequence_update_privileges: false,
        owns_relations: false, has_relation_write_privileges: false, has_column_write_privileges: false,
        has_sequence_write_privileges: false, has_schema_create_privileges: false, has_security_definer_execute_privileges: false,
        has_database_create_privilege: false, has_database_temp_privilege: false, has_existing_temp_schema: false
      }] };
      if (sql.includes('FROM privacy_recovery_replay_receipts')) return { rowCount: 0, rows: [] };
      if (sql.includes('FROM privacy_recovery_events')) return { rowCount: 1, rows: [giftEvent] };
      if (sql.includes('FROM gift_delivery_orders') && sql.includes('sender_id, recipient_id')) {
        return { rowCount: 1, rows: [{ sender_id: senderId, recipient_id: recipientId }] };
      }
      if (sql === 'SELECT id FROM users WHERE id = $1') return { rowCount: 1, rows: [{ id: recipientId }] };
      if (sql.includes('FROM gift_delivery_orders') && sql.includes('FOR UPDATE')) {
        return { rowCount: 1, rows: [{
          id: orderId, sender_id: senderId, recipient_id: recipientId,
          status: 'address_verified', payment_status: 'authorization_pending',
          consent_withdrawn_at: null, dispatched_at: null
        }] };
      }
      throw new Error('unexpected_query:' + sql);
    },
    release() {}
  };
  await assert.rejects(
    applyPrivateMediaPrivacyRecoveryEvent({
      pool: { async connect() { return client; } },
      mapping: {
        sequence: '79', eventId, eventType: giftEvent.event_type,
        status: 'matched', subjectUserId: recipientId, resourceId: orderId
      },
      env: isolatedEnv,
      pseudonymKey: key
    }),
    /privacy_recovery_gift_order_consent_state_conflict/
  );
  assert.equal(calls.some(sql => sql.includes('UPDATE gift_delivery_orders')), false);
  assert.equal(calls.some(sql => sql.includes('DELETE FROM gift_address_vault_entries')), false);
  assert.ok(calls.includes('ROLLBACK'));
});


test('executor accepts an already-withdrawn gift draft event after enclosing order replay', async () => {
  const { createHmac } = await import('node:crypto');
  const recipientId = '123e4567-e89b-42d3-a456-426614174050';
  const senderId = '123e4567-e89b-42d3-a456-426614174051';
  const orderId = '123e4567-e89b-42d3-a456-426614174052';
  const eventId = '123e4567-e89b-42d3-a456-426614174053';
  const key = 'gift-draft-replay-test-key-material-that-is-long-enough';
  const hmac = value => createHmac('sha256', key).update(value, 'utf8').digest('hex');
  const giftEvent = {
    ledger_sequence: '80', event_id: eventId, schema_version: 1,
    event_type: 'gift_address_draft_consent_withdrawn',
    subject_ref: hmac(recipientId), resource_ref: hmac(orderId),
    occurred_at: new Date('2026-11-14T08:00:00.000Z'),
    received_at: new Date('2026-11-14T08:00:01.000Z')
  };
  const digest = createHash('sha256').update(JSON.stringify([
    '80', eventId, '1', giftEvent.event_type, giftEvent.subject_ref,
    giftEvent.resource_ref, giftEvent.occurred_at.toISOString(),
    giftEvent.received_at.toISOString()
  ])).digest('hex');
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' ||
          sql.includes('pg_advisory_xact_lock')) return { rowCount: null, rows: [] };
      if (sql.includes('SELECT current_database() AS database_name')) return { rowCount: 1, rows: [{
        database_name: 'vow_restore_test', database_role: 'vow_restore_replay_test'
      }] };
      if (sql.includes('FROM pg_roles r')) return { rowCount: 1, rows: [{
        rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false,
        rolbypassrls: false, rolcanlogin: true, has_role_memberships: false,
        has_relation_write_outside_allowlist: false, has_unsafe_relation_privileges: false,
        has_sequence_write_outside_allowlist: false, has_sequence_update_privileges: false,
        owns_relations: false, has_relation_write_privileges: false, has_column_write_privileges: false,
        has_sequence_write_privileges: false, has_schema_create_privileges: false, has_security_definer_execute_privileges: false,
        has_database_create_privilege: false, has_database_temp_privilege: false, has_existing_temp_schema: false
      }] };
      if (sql.includes('FROM privacy_recovery_replay_receipts')) return { rowCount: 0, rows: [] };
      if (sql.includes('FROM privacy_recovery_events')) return { rowCount: 1, rows: [giftEvent] };
      if (sql.includes('FROM gift_delivery_orders') && sql.includes('sender_id, recipient_id')) {
        return { rowCount: 1, rows: [{ sender_id: senderId, recipient_id: recipientId }] };
      }
      if (sql === 'SELECT id FROM users WHERE id = $1') return { rowCount: 1, rows: [{ id: recipientId }] };
      if (sql.includes('FROM gift_address_draft_consent_events')) {
        return { rowCount: 1, rows: [{ action: 'withdrawn', consent_version: 1 }] };
      }
      if (sql.includes('SELECT order_id FROM gift_address_drafts')) return { rowCount: 0, rows: [] };
      if (sql.includes('INSERT INTO privacy_recovery_replay_receipts')) return { rowCount: 1, rows: [] };
      if (sql.includes('INSERT INTO privacy_recovery_replay_effects')) return { rowCount: 1, rows: [] };
      throw new Error('unexpected_query:' + sql);
    },
    release() {}
  };
  const result = await applyPrivateMediaPrivacyRecoveryEvent({
    pool: { async connect() { return client; } },
    mapping: {
      sequence: '80', eventId, eventType: giftEvent.event_type,
      status: 'matched', subjectUserId: recipientId, resourceId: orderId
    },
    env: isolatedEnv,
    pseudonymKey: key
  });
  assert.deepEqual(result, {
    applied: true, alreadyApplied: false,
    outcome: 'gift_address_draft_consent_withdrawn'
  });
  assert.equal(calls.some(call => call.sql.includes('DELETE FROM gift_address_drafts')), false);
  assert.equal(calls.some(call => call.sql.includes('INSERT INTO gift_address_draft_consent_events')), false);
  assert.equal(calls.some(call => call.sql.includes('INSERT INTO privacy_recovery_replay_receipts')), true);
  assert.equal(calls.some(call => call.sql.includes('INSERT INTO privacy_recovery_replay_effects')), true);
});


test('executor replays ad consent revocation as a complete opt-out with immutable history', async () => {
  const { createHmac } = await import('node:crypto');
  const userId = '123e4567-e89b-42d3-a456-426614174060';
  const eventId = '123e4567-e89b-42d3-a456-426614174061';
  const key = 'ad-consent-replay-test-key-material-long-enough-32';
  const occurredAt = new Date('2026-11-14T08:00:00.000Z');
  const receivedAt = new Date('2026-11-14T08:00:01.000Z');
  const subjectRef = createHmac('sha256', key).update(userId, 'utf8').digest('hex');
  const adEvent = {
    ledger_sequence: '81', event_id: eventId, schema_version: 1,
    event_type: 'ad_consent_revoked', subject_ref: subjectRef, resource_ref: null,
    occurred_at: occurredAt, received_at: receivedAt
  };
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' ||
          sql.includes('pg_advisory_xact_lock')) return { rowCount: null, rows: [] };
      if (sql.includes('SELECT current_database() AS database_name')) return { rowCount: 1, rows: [{
        database_name: 'vow_restore_test', database_role: 'vow_restore_replay_test'
      }] };
      if (sql.includes('FROM pg_roles r')) return { rowCount: 1, rows: [{
        rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false,
        rolbypassrls: false, rolcanlogin: true, has_role_memberships: false,
        has_relation_write_outside_allowlist: false, has_unsafe_relation_privileges: false,
        has_sequence_write_outside_allowlist: false, has_sequence_update_privileges: false,
        owns_relations: false, has_relation_write_privileges: false, has_column_write_privileges: false,
        has_sequence_write_privileges: false, has_schema_create_privileges: false, has_security_definer_execute_privileges: false,
        has_database_create_privilege: false, has_database_temp_privilege: false, has_existing_temp_schema: false
      }] };
      if (sql.includes('FROM privacy_recovery_replay_receipts')) return { rowCount: 0, rows: [] };
      if (sql.includes('FROM privacy_recovery_events')) return { rowCount: 1, rows: [adEvent] };
      if (sql === 'SELECT id FROM users WHERE id = $1') return { rowCount: 1, rows: [{ id: userId }] };
      if (sql.includes('INSERT INTO ad_consent_preferences')) return { rowCount: 1, rows: [] };
      if (sql.includes('INSERT INTO ad_consent_history')) return { rowCount: 1, rows: [] };
      if (sql.includes('INSERT INTO privacy_recovery_replay_receipts')) return { rowCount: 1, rows: [] };
      if (sql.includes('INSERT INTO privacy_recovery_replay_effects')) return { rowCount: 1, rows: [] };
      throw new Error('unexpected_query:' + sql);
    },
    release() {}
  };
  const result = await applyPrivateMediaPrivacyRecoveryEvent({
    pool: { async connect() { return client; } },
    mapping: {
      sequence: '81', eventId, eventType: adEvent.event_type,
      status: 'matched', subjectUserId: userId, resourceId: null
    },
    env: isolatedEnv,
    pseudonymKey: key
  });
  assert.deepEqual(result, {
    applied: true, alreadyApplied: false,
    outcome: 'ad_consent_revoked'
  });
  const preferenceWrite = calls.find(call => call.sql.includes('INSERT INTO ad_consent_preferences'));
  assert.deepEqual(preferenceWrite.params, [userId, 1]);
  assert.match(preferenceWrite.sql, /ads_consent = FALSE/);
  assert.match(preferenceWrite.sql, /category_consents = '\{\}'::jsonb/);
  const historyWrite = calls.find(call => call.sql.includes('INSERT INTO ad_consent_history'));
  assert.deepEqual(historyWrite.params, [
    userId, 1,
    JSON.stringify({
      adsConsent: false, dateOffersConsent: false, weddingOffersConsent: false,
      marriagePlanningOptIn: false, categoryConsents: {}
    })
  ]);
  assert.ok(calls.some(call => call.sql.includes('INSERT INTO privacy_recovery_replay_receipts')));
});


test('executor rejects subject-only ad consent events carrying a resource reference', async () => {
  const { createHmac } = await import('node:crypto');
  const userId = '123e4567-e89b-42d3-a456-426614174080';
  const eventId = '123e4567-e89b-42d3-a456-426614174081';
  const key = 'ad-consent-resource-shape-test-key-long-enough';
  const subjectRef = createHmac('sha256', key).update(userId, 'utf8').digest('hex');
  const badEvent = {
    ledger_sequence: '82', event_id: eventId, schema_version: 1,
    event_type: 'ad_consent_revoked', subject_ref: subjectRef,
    resource_ref: 'a'.repeat(64),
    occurred_at: new Date('2026-11-14T08:00:00.000Z'),
    received_at: new Date('2026-11-14T08:00:01.000Z')
  };
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql === 'BEGIN' || sql === 'ROLLBACK' || sql.includes('pg_advisory_xact_lock')) {
        return { rowCount: null, rows: [] };
      }
      if (sql.includes('SELECT current_database() AS database_name')) return { rowCount: 1, rows: [{
        database_name: 'vow_restore_test', database_role: 'vow_restore_replay_test'
      }] };
      if (sql.includes('FROM pg_roles r')) return { rowCount: 1, rows: [{
        rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false,
        rolbypassrls: false, rolcanlogin: true, has_role_memberships: false,
        has_relation_write_outside_allowlist: false, has_unsafe_relation_privileges: false,
        has_sequence_write_outside_allowlist: false, has_sequence_update_privileges: false,
        owns_relations: false, has_relation_write_privileges: false, has_column_write_privileges: false,
        has_sequence_write_privileges: false, has_schema_create_privileges: false, has_security_definer_execute_privileges: false,
        has_database_create_privilege: false, has_database_temp_privilege: false, has_existing_temp_schema: false
      }] };
      if (sql.includes('FROM privacy_recovery_replay_receipts')) return { rowCount: 0, rows: [] };
      if (sql.includes('FROM privacy_recovery_events')) return { rowCount: 1, rows: [badEvent] };
      throw new Error('unexpected_query:' + sql);
    },
    release() {}
  };
  await assert.rejects(
    applyPrivateMediaPrivacyRecoveryEvent({
      pool: { async connect() { return client; } },
      mapping: {
        sequence: '82', eventId, eventType: 'ad_consent_revoked',
        status: 'matched', subjectUserId: userId, resourceId: null
      },
      env: isolatedEnv,
      pseudonymKey: key
    }),
    /privacy_recovery_unexpected_resource_mapping/
  );
  assert.equal(calls.some(sql => sql.includes('INSERT INTO ad_consent_preferences')), false);
  assert.ok(calls.includes('ROLLBACK'));
});


test('executor destroys its client after a lost BEGIN acknowledgement', async () => {
  const beginFailure = new Error('executor_begin_ack_lost');
  const fixture = fakePool({ beginFailure });
  await assert.rejects(
    applyPrivateMediaPrivacyRecoveryEvent({
      pool: fixture.pool, mapping, env: isolatedEnv, pseudonymKey: 'x'.repeat(32)
    }),
    /executor_begin_ack_lost/
  );
  assert.equal(fixture.calls.some(call => call.sql === 'ROLLBACK'), false);
  assert.equal(fixture.releasedWith, beginFailure);
});

test('executor destroys its client after an ambiguous COMMIT without issuing ROLLBACK', async () => {
  const receipt = {
    ledger_sequence: '42',
    event_id: event.event_id,
    event_digest: digest,
    event_type: event.event_type,
    outcome_code: 'photo_erasure_queued'
  };
  const commitFailure = new Error('executor_commit_ack_lost');
  const fixture = fakePool({ receipt, commitFailure });
  await assert.rejects(
    applyPrivateMediaPrivacyRecoveryEvent({
      pool: fixture.pool, mapping, env: isolatedEnv, pseudonymKey: 'x'.repeat(32)
    }),
    /executor_commit_ack_lost/
  );
  assert.equal(fixture.calls.some(call => call.sql === 'ROLLBACK'), false);
  assert.equal(fixture.releasedWith, commitFailure);
});
