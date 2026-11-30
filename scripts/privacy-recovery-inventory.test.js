import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { runPrivacyRecoveryInventory } from './privacy-recovery-inventory.js';

const key = 'privacy-recovery-inventory-test-key-32-bytes';
const userId = randomUUID();
const photoId = randomUUID();
const ref = id => createHmac('sha256', key).update(id, 'utf8').digest('hex');
const env = {
  NODE_ENV: 'test',
  PRIVACY_RECOVERY_RESTORE_ISOLATED: 'true',
  DATABASE_URL: 'postgres://localhost/isolated_restore',
  PRIVACY_RECOVERY_LEDGER_PSEUDONYM_KEY: key,
  PRIVACY_RECOVERY_RESTORE_DATABASE_NAME: 'vow_restore_test',
  PRIVACY_RECOVERY_RESTORE_DATABASE_ROLE: 'vow_restore_runner',
  PRIVACY_RECOVERY_RESTORE_CONFIRMATION: 'ISOLATED_RESTORE_ONLY'
};

function fakePool({ events = [], users = [], voiceIntros = [], photos = [], giftOrders = [] } = {}) {
  const calls = [];
  const data = { events, users, voiceIntros, photos, giftOrders };
  return {
    calls,
    async connect() {
      return {
        async query(sql) {
          calls.push(sql);
          if (sql.includes('SELECT current_database() AS database_name')) return { rows: [{ database_name: 'vow_restore_test', database_role: 'vow_restore_runner' }], rowCount: 1 };
          if (sql.includes('FROM pg_roles r')) return { rows: [{ rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false, rolcanlogin: true, has_role_memberships: false, has_relation_write_privileges: false, has_sequence_write_privileges: false, has_schema_create_privileges: false, has_database_create_privilege: false }], rowCount: 1 };
          if (sql.startsWith('SELECT ledger_sequence')) return { rows: data.events, rowCount: data.events.length };
          if (sql === 'SELECT id FROM users') return { rows: data.users, rowCount: data.users.length };
          if (sql.startsWith('SELECT id, user_id FROM profile_voice_intros')) return { rows: data.voiceIntros, rowCount: data.voiceIntros.length };
          if (sql.startsWith('SELECT id, user_id FROM photo_assets')) return { rows: data.photos, rowCount: data.photos.length };
          if (sql.startsWith('SELECT id, recipient_id AS user_id FROM gift_delivery_orders')) return { rows: data.giftOrders, rowCount: data.giftOrders.length };
          return { rows: [], rowCount: 0 };
        },
        release() { calls.push('RELEASE'); }
      };
    }
  };
}

test('empty but valid Ledger export is ready for domain replay', async () => {
  const pool = fakePool();
  const report = await runPrivacyRecoveryInventory({ pool, env });
  assert.equal(report.eventCount, 0);
  assert.equal(report.matchedCount, 0);
  assert.equal(report.unresolvedCount, 0);
  assert.equal(report.unsupportedEventCount, 0);
  assert.equal(report.firstSequence, null);
  assert.equal(report.lastSequence, null);
  assert.equal(report.readyForDomainReplay, true,
    'an authenticated zero-event export has no domain work to replay');
  assert.ok(pool.calls[0].includes('READ ONLY'));
  assert.equal(pool.calls.at(-2), 'COMMIT');
});

test('read-only inventory maps staged event and emits counts without identifiers', async () => {
  const pool = fakePool({
    events: [{
      sequence: 4, event_id: randomUUID(), event_type: 'private_photo_erasure_requested',
      subject_ref: ref(userId), resource_ref: ref(photoId)
    }],
    users: [{ id: userId }], photos: [{ id: photoId, user_id: userId }]
  });
  const report = await runPrivacyRecoveryInventory({ pool, env });
  assert.equal(report.readyForDomainReplay, true);
  assert.equal(report.matchedCount, 1);
  assert.equal(report.firstSequence, 4);
  assert.equal(report.lastSequence, 4);
  assert.equal(JSON.stringify(report).includes(userId), false);
  assert.equal(JSON.stringify(report).includes(photoId), false);
  assert.ok(pool.calls[0].includes('READ ONLY'));
  assert.equal(pool.calls.at(-2), 'COMMIT');
  assert.ok(!pool.calls.some(call => /^(INSERT|UPDATE|DELETE|TRUNCATE)/i.test(call)));
});

test('unresolved mappings fail readiness and report only sequence numbers', async () => {
  const pool = fakePool({
    events: [{
      sequence: 1, event_id: randomUUID(), event_type: 'account_erasure_requested',
      subject_ref: ref(userId), resource_ref: null
    }]
  });
  const report = await runPrivacyRecoveryInventory({ pool, env });
  assert.equal(report.readyForDomainReplay, false);
  assert.equal(report.unresolvedSequences[0], 1);
  assert.equal(report.byStatus.subject_unmatched, 1);
});

test('matched events from unsupported domains do not report replay readiness', async () => {
  const pool = fakePool({
    events: [{
      sequence: 1, event_id: randomUUID(), event_type: 'account_erasure_requested',
      subject_ref: ref(userId), resource_ref: null
    }],
    users: [{ id: userId }]
  });
  const report = await runPrivacyRecoveryInventory({ pool, env });
  assert.equal(report.matchedCount, 1);
  assert.equal(report.unresolvedCount, 0);
  assert.equal(report.supportedEventCount, 0);
  assert.equal(report.unsupportedEventCount, 1);
  assert.deepEqual(report.unsupportedEventSequences, [1]);
  assert.equal(report.readyForDomainReplay, false);
});

test('account erasure remains blocked even with matched subjects', async () => {
  const eventTypes = [
    'account_erasure_requested'
  ];
  const giftOrderId = randomUUID();
  const pool = fakePool({
    events: eventTypes.map((event_type, index) => ({
      sequence: index + 1, event_id: randomUUID(), event_type,
      subject_ref: ref(userId),
      resource_ref: event_type === 'gift_order_consent_withdrawn' ? ref(giftOrderId) : null
    })),
    users: [{ id: userId }],
    giftOrders: [{ id: giftOrderId, user_id: userId }]
  });
  const report = await runPrivacyRecoveryInventory({ pool, env });
  assert.equal(report.matchedCount, eventTypes.length);
  assert.equal(report.unresolvedCount, 0);
  assert.equal(report.unsupportedEventCount, eventTypes.length);
  assert.deepEqual(report.unsupportedEventSequences, [1]);
  assert.equal(report.readyForDomainReplay, false);
});

test('recognizes L3 consent withdrawal as supported by the isolated replay executor', async () => {
  const pool = fakePool({
    events: [{
      sequence: 1, event_id: randomUUID(), event_type: 'identity_l3_consent_withdrawn',
      subject_ref: ref(userId), resource_ref: null
    }],
    users: [{ id: userId }]
  });
  const report = await runPrivacyRecoveryInventory({ pool, env });
  assert.equal(report.matchedCount, 1);
  assert.equal(report.supportedEventCount, 1);
  assert.equal(report.unsupportedEventCount, 0);
  assert.equal(report.readyForDomainReplay, true);
});

test('refuses production or non-isolated execution before opening a connection', async () => {
  let connected = false;
  const pool = { async connect() { connected = true; } };
  await assert.rejects(runPrivacyRecoveryInventory({
    pool, env: { ...env, NODE_ENV: 'production' }
  }), /requires_isolated_restore/);
  await assert.rejects(runPrivacyRecoveryInventory({
    pool, env: { ...env, PRIVACY_RECOVERY_RESTORE_ISOLATED: 'false' }
  }), /requires_isolated_restore/);
  assert.equal(connected, false);
});

test('rejects gaps in the staged ledger sequence and rolls back', async () => {
  const pool = fakePool({ events: [
    { sequence: 1, event_id: randomUUID(), event_type: 'account_erasure_requested', subject_ref: ref(userId), resource_ref: null },
    { sequence: 3, event_id: randomUUID(), event_type: 'account_erasure_requested', subject_ref: ref(userId), resource_ref: null }
  ] });
  await assert.rejects(runPrivacyRecoveryInventory({ pool, env }), /staged_sequence_gap/);
  assert.ok(pool.calls.includes('ROLLBACK'));
});

test('maps address-draft withdrawal as supported by the isolated replay executor', async () => {
  const orderId = randomUUID();
  const pool = fakePool({
    events: [{
      sequence: 1, event_id: randomUUID(), event_type: 'gift_address_draft_consent_withdrawn',
      subject_ref: ref(userId), resource_ref: ref(orderId)
    }],
    users: [{ id: userId }],
    giftOrders: [{ id: orderId, user_id: userId }]
  });
  const report = await runPrivacyRecoveryInventory({ pool, env });
  assert.equal(report.matchedCount, 1);
  assert.equal(report.byEventType.gift_address_draft_consent_withdrawn, 1);
  assert.equal(report.supportedEventCount, 1);
  assert.equal(report.unsupportedEventCount, 0);
  assert.equal(report.readyForDomainReplay, true);
  assert.equal(report.candidateCounts.giftOrders, 1);
});


test('maps gift-order consent withdrawal as supported by the isolated replay executor', async () => {
  const orderId = randomUUID();
  const pool = fakePool({
    events: [{
      sequence: 1, event_id: randomUUID(), event_type: 'gift_order_consent_withdrawn',
      subject_ref: ref(userId), resource_ref: ref(orderId)
    }],
    users: [{ id: userId }],
    giftOrders: [{ id: orderId, user_id: userId }]
  });
  const report = await runPrivacyRecoveryInventory({ pool, env });
  assert.equal(report.matchedCount, 1);
  assert.equal(report.byEventType.gift_order_consent_withdrawn, 1);
  assert.equal(report.supportedEventCount, 1);
  assert.equal(report.unsupportedEventCount, 0);
  assert.equal(report.readyForDomainReplay, true);
  assert.equal(report.candidateCounts.giftOrders, 1);
});


test('maps ad consent revocation as supported by the isolated replay executor', async () => {
  const pool = fakePool({
    events: [{
      sequence: 1, event_id: randomUUID(), event_type: 'ad_consent_revoked',
      subject_ref: ref(userId), resource_ref: null
    }],
    users: [{ id: userId }]
  });
  const report = await runPrivacyRecoveryInventory({ pool, env });
  assert.equal(report.matchedCount, 1);
  assert.equal(report.byEventType.ad_consent_revoked, 1);
  assert.equal(report.supportedEventCount, 1);
  assert.equal(report.unsupportedEventCount, 0);
  assert.equal(report.readyForDomainReplay, true);
});
