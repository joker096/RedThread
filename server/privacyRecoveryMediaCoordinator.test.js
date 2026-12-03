import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { runPrivateMediaPrivacyRecovery } from './privacyRecoveryMediaCoordinator.js';

const userId = '123e4567-e89b-42d3-a456-426614174000';
const key = 'recovery-test-key-material-which-is-long-enough';
const subjectRef = createHmac('sha256', key).update(userId, 'utf8').digest('hex');

function eventDigest(event) {
  const canonical = [
    String(event.sequence), event.event_id, String(event.schema_version), event.event_type,
    String(event.subject_ref).toLowerCase(), event.resource_ref?.toLowerCase() ?? null,
    new Date(event.occurred_at).toISOString(), new Date(event.received_at).toISOString()
  ];
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function poolFor({ events = [], users = [{ id: userId }], voiceIntros = [], photos = [], giftOrders = [], receipts = [], failEventRead = false, rollbackFailure = null, beginFailure = null, commitFailure = null } = {}) {
  const calls = [];
  let releasedWith;
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.startsWith('BEGIN TRANSACTION')) { if (beginFailure) throw beginFailure; return { rows: [] }; }
      if (sql === 'COMMIT' && commitFailure) throw commitFailure;
      if (sql.includes('SELECT current_database() AS database_name')) return { rows: [{ database_name: 'vow_restore_test', database_role: 'vow_restore_replay_test' }] };
      if (sql.includes('FROM pg_roles r')) return { rows: [{ rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false, rolcanlogin: true, has_role_memberships: false, has_relation_write_outside_allowlist: false, has_unsafe_relation_privileges: false, has_sequence_write_outside_allowlist: false, has_sequence_update_privileges: false, owns_relations: false, has_relation_write_privileges: false, has_sequence_write_privileges: false, has_schema_create_privileges: false, has_security_definer_execute_privileges: false, has_database_create_privilege: false, has_database_temp_privilege: false, has_existing_temp_schema: false }], rowCount: 1 };
      if (sql.includes('FROM privacy_recovery_replay_receipts')) return { rows: receipts };
      if (sql.includes('FROM privacy_recovery_events')) {
        if (failEventRead) throw new Error('privacy_recovery_snapshot_read_failed');
        return { rows: events };
      }
      if (sql === 'SELECT id FROM users') return { rows: users };
      if (sql.startsWith('SELECT id, user_id FROM profile_voice_intros')) return { rows: voiceIntros };
      if (sql.startsWith('SELECT id, user_id FROM photo_assets')) return { rows: photos };
      if (sql.startsWith('SELECT id, recipient_id AS user_id FROM gift_delivery_orders')) return { rows: giftOrders };
      if (sql === 'ROLLBACK' && rollbackFailure) throw rollbackFailure;
      if (sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
      throw new Error('unexpected_query');
    },
    release(error) { calls.push('RELEASE'); releasedWith = error; }
  };
  return { pool: { async connect() { return client; } }, calls, get releasedWith() { return releasedWith; } };
}

const isolatedEnv = {
  NODE_ENV: 'test',
  PRIVACY_RECOVERY_RESTORE_ISOLATED: 'true',
  PRIVACY_RECOVERY_LEDGER_PSEUDONYM_KEY: key,
  PRIVACY_RECOVERY_RESTORE_DATABASE_NAME: 'vow_restore_test',
  PRIVACY_RECOVERY_RESTORE_DATABASE_ROLE: 'vow_restore_replay_test',
  PRIVACY_RECOVERY_RESTORE_CONFIRMATION: 'ISOLATED_RESTORE_ONLY'
};

test('coordinator stops at the first unsupported event without replaying later events', async () => {
  const { pool, calls } = poolFor({
    events: [{
      sequence: '1',
      event_id: '123e4567-e89b-42d3-a456-426614174001',
      event_type: 'account_erasure_requested',
      subject_ref: subjectRef,
      resource_ref: null
    }, {
      sequence: '2',
      event_id: '123e4567-e89b-42d3-a456-426614174002',
      event_type: 'private_photo_erasure_requested',
      subject_ref: subjectRef,
      resource_ref: 'b'.repeat(64)
    }]
  });
  const result = await runPrivateMediaPrivacyRecovery({
    pool, env: isolatedEnv, snapshotLedgerSequence: 0, throughSequence: 2
  });
  assert.deepEqual(result, {
    complete: false,
    processedCount: 0,
    alreadyAppliedCount: 0,
    blockedSequence: 1,
    blockedEventType: 'account_erasure_requested',
    blockedReason: 'manual_reconciliation_required',
    throughSequence: 2
  });
  assert.equal(calls.includes('COMMIT'), true);
});

test('coordinator preflights the full batch before applying any supported prefix', async () => {
  const photoId = '123e4567-e89b-42d3-a456-426614174005';
  const photoRef = createHmac('sha256', key).update(photoId, 'utf8').digest('hex');
  const { pool } = poolFor({
    events: [{
      sequence: '1',
      event_id: '123e4567-e89b-42d3-a456-426614174006',
      event_type: 'private_photo_erasure_requested',
      subject_ref: subjectRef,
      resource_ref: photoRef
    }, {
      sequence: '2',
      event_id: '123e4567-e89b-42d3-a456-426614174007',
      event_type: 'account_erasure_requested',
      subject_ref: subjectRef,
      resource_ref: null
    }],
    photos: [{ id: photoId, user_id: userId }]
  });
  const applied = [];
  const result = await runPrivateMediaPrivacyRecovery({
    pool, env: isolatedEnv, snapshotLedgerSequence: 0, throughSequence: 2,
    applyEvent: async ({ mapping }) => {
      applied.push(mapping);
      return { applied: true, alreadyApplied: false };
    }
  });
  assert.deepEqual(applied, []);
  assert.deepEqual(result, {
    complete: false,
    processedCount: 0,
    alreadyAppliedCount: 0,
    blockedSequence: 2,
    blockedEventType: 'account_erasure_requested',
    blockedReason: 'manual_reconciliation_required',
    throughSequence: 2
  });
});

test('coordinator preflights the full batch before applying a supported prefix', async () => {
  const photoId = '123e4567-e89b-42d3-a456-426614174005';
  const photoRef = createHmac('sha256', key).update(photoId, 'utf8').digest('hex');
  const { pool } = poolFor({
    events: [{
      sequence: '1',
      event_id: '123e4567-e89b-42d3-a456-426614174006',
      event_type: 'private_photo_erasure_requested',
      subject_ref: subjectRef,
      resource_ref: photoRef
    }, {
      sequence: '2',
      event_id: '123e4567-e89b-42d3-a456-426614174007',
      event_type: 'account_erasure_requested',
      subject_ref: subjectRef,
      resource_ref: null
    }],
    photos: [{ id: photoId, user_id: userId }]
  });
  const applied = [];
  const result = await runPrivateMediaPrivacyRecovery({
    pool, env: isolatedEnv, snapshotLedgerSequence: 0, throughSequence: 2,
    applyEvent: async ({ mapping }) => {
      applied.push(mapping);
      return { applied: true, alreadyApplied: false };
    }
  });
  assert.deepEqual(applied, []);
  assert.deepEqual(result, {
    complete: false,
    processedCount: 0,
    alreadyAppliedCount: 0,
    blockedSequence: 2,
    blockedEventType: 'account_erasure_requested',
    blockedReason: 'manual_reconciliation_required',
    throughSequence: 2
  });
});


test('coordinator maps and replays recipient-owned gift-order consent withdrawals', async () => {
  const recipientId = userId;
  const orderId = '123e4567-e89b-42d3-a456-426614174099';
  const orderRef = createHmac('sha256', key).update(orderId, 'utf8').digest('hex');
  const { pool, calls } = poolFor({
    events: [{
      sequence: '1',
      event_id: '123e4567-e89b-42d3-a456-426614174098',
      event_type: 'gift_order_consent_withdrawn',
      subject_ref: subjectRef,
      resource_ref: orderRef
    }],
    giftOrders: [{ id: orderId, user_id: recipientId }]
  });
  let appliedCount = 0;
  const result = await runPrivateMediaPrivacyRecovery({
    pool,
    env: isolatedEnv,
    snapshotLedgerSequence: 0,
    throughSequence: 1,
    applyEvent: async () => {
      appliedCount += 1;
      return { applied: true, alreadyApplied: false };
    }
  });
  assert.equal(calls.includes('SELECT id, recipient_id AS user_id FROM gift_delivery_orders'), true);
  assert.equal(appliedCount, 1);
  assert.deepEqual(result, {
    complete: true,
    processedCount: 1,
    alreadyAppliedCount: 0,
    blockedSequence: null,
    blockedEventType: null,
    throughSequence: 1
  });
});

test('coordinator permits address-draft consent withdrawal after mapping recipient-owned order', async () => {
  const orderId = '123e4567-e89b-42d3-a456-426614174088';
  const orderRef = createHmac('sha256', key).update(orderId, 'utf8').digest('hex');
  const { pool, calls } = poolFor({
    events: [{
      sequence: '1',
      event_id: '123e4567-e89b-42d3-a456-426614174089',
      event_type: 'gift_address_draft_consent_withdrawn',
      subject_ref: subjectRef,
      resource_ref: orderRef
    }],
    giftOrders: [{ id: orderId, user_id: userId }]
  });
  const applied = [];
  const result = await runPrivateMediaPrivacyRecovery({
    pool, env: isolatedEnv, snapshotLedgerSequence: 0, throughSequence: 1,
    applyEvent: async ({ mapping }) => {
      applied.push(mapping);
      return { applied: true, alreadyApplied: false };
    }
  });
  assert.equal(calls.includes('SELECT id, recipient_id AS user_id FROM gift_delivery_orders'), true);
  assert.equal(applied.length, 1);
  assert.equal(applied[0].eventType, 'gift_address_draft_consent_withdrawn');
  assert.equal(applied[0].status, 'matched');
  assert.equal(applied[0].resourceId, orderId);
  assert.equal(result.complete, true);
  assert.equal(result.processedCount, 1);
});

test('coordinator rejects an incomplete staged sequence range', async () => {
  const { pool, calls } = poolFor({ events: [] });
  await assert.rejects(
    runPrivateMediaPrivacyRecovery({
      pool, env: isolatedEnv, snapshotLedgerSequence: 10, throughSequence: 11
    }),
    /privacy_recovery_executor_sequence_range_incomplete/
  );
  assert.equal(calls.includes('ROLLBACK'), true);
  assert.equal(calls.includes('COMMIT'), false);
});

test('coordinator destroys pooled client when rollback fails during snapshot read', async () => {
  const rollbackFailure = new Error('rollback connection lost');
  const fixture = poolFor({
    failEventRead: true,
    rollbackFailure
  });
  const { pool, calls } = fixture;
  await assert.rejects(
    runPrivateMediaPrivacyRecovery({
      pool, env: isolatedEnv, snapshotLedgerSequence: 0, throughSequence: 1
    }),
    /privacy_recovery_snapshot_read_failed/
  );
  assert.equal(calls.includes('ROLLBACK'), true);
  assert.equal(fixture.releasedWith, rollbackFailure,
    'failed rollback must poison and discard the pooled connection');
});

test('coordinator requires an explicitly isolated non-production environment', async () => {
  const { pool, calls } = poolFor();
  await assert.rejects(
    runPrivateMediaPrivacyRecovery({
      pool,
      env: { ...isolatedEnv, NODE_ENV: 'production' },
      snapshotLedgerSequence: 0,
      throughSequence: 0
    }),
    /privacy_recovery_executor_requires_isolated_restore/
  );
  assert.equal(calls.length, 0);
});

test('empty verified range completes without touching domain state', async () => {
  const { pool, calls } = poolFor();
  const result = await runPrivateMediaPrivacyRecovery({
    pool, env: isolatedEnv, snapshotLedgerSequence: 25, throughSequence: 25
  });
  assert.deepEqual(result, {
    complete: true,
    processedCount: 0,
    alreadyAppliedCount: 0,
    blockedSequence: null,
    blockedEventType: null,
    throughSequence: 25
  });
  assert.equal(calls.some(sql => sql === 'SELECT id FROM users'), true);
});


test('coordinator delegates unresolved resource mapping to receipt-first executor for safe resume', async () => {
  const resourceId = '123e4567-e89b-42d3-a456-426614174003';
  const resourceRef = createHmac('sha256', key).update(resourceId, 'utf8').digest('hex');
  const { pool } = poolFor({
    events: [{
      sequence: '1',
      event_id: '123e4567-e89b-42d3-a456-426614174004',
      schema_version: 1,
      event_type: 'private_photo_erasure_requested',
      subject_ref: subjectRef,
      resource_ref: resourceRef,
      occurred_at: '2026-01-01T00:00:00.000Z',
      received_at: '2026-01-01T00:00:01.000Z'
    }],
    photos: [],
    receipts: [{
      ledger_sequence: '1',
      event_id: '123e4567-e89b-42d3-a456-426614174004',
      event_type: 'private_photo_erasure_requested',
      event_digest: eventDigest({
        sequence: '1',
        event_id: '123e4567-e89b-42d3-a456-426614174004',
        schema_version: 1,
        event_type: 'private_photo_erasure_requested',
        subject_ref: subjectRef,
        resource_ref: resourceRef,
        occurred_at: '2026-01-01T00:00:00.000Z',
        received_at: '2026-01-01T00:00:01.000Z'
      })
    }]
  });
  const applied = [];
  const result = await runPrivateMediaPrivacyRecovery({
    pool,
    env: isolatedEnv,
    snapshotLedgerSequence: 0,
    throughSequence: 1,
    applyEvent: async ({ mapping }) => {
      applied.push(mapping);
      assert.equal(mapping.status, 'resource_unmatched');
      return { applied: false, alreadyApplied: true, outcome: 'photo_erasure_queued' };
    }
  });
  assert.equal(applied.length, 1);
  assert.deepEqual(result, {
    complete: true,
    processedCount: 0,
    alreadyAppliedCount: 1,
    blockedSequence: null,
    blockedEventType: null,
    throughSequence: 1
  });
});


test('coordinator blocks account erasure before applying any supported prefix', async () => {
  const photoId = '123e4567-e89b-42d3-a456-426614174005';
  const photoRef = createHmac('sha256', key).update(photoId, 'utf8').digest('hex');
  const blockedTypes = [
    'account_erasure_requested'
  ];
  const draftOrderId = '123e4567-e89b-42d3-a456-426614174088';
  const draftOrderRef = createHmac('sha256', key).update(draftOrderId, 'utf8').digest('hex');

  for (const blockedType of blockedTypes) {
    const { pool } = poolFor({
      events: [{
        sequence: '1',
        event_id: '123e4567-e89b-42d3-a456-426614174006',
        event_type: 'private_photo_erasure_requested',
        subject_ref: subjectRef,
        resource_ref: photoRef
      }, {
        sequence: '2',
        event_id: '123e4567-e89b-42d3-a456-426614174007',
        event_type: blockedType,
        subject_ref: subjectRef,
        resource_ref: blockedType === 'gift_address_draft_consent_withdrawn' ? draftOrderRef : null
      }],
      photos: [{ id: photoId, user_id: userId }],
      giftOrders: blockedType === 'gift_address_draft_consent_withdrawn'
        ? [{ id: draftOrderId, user_id: userId }]
        : []
    });
    let appliedCount = 0;
    const result = await runPrivateMediaPrivacyRecovery({
      pool,
      env: isolatedEnv,
      snapshotLedgerSequence: 0,
      throughSequence: 2,
      applyEvent: async () => {
        appliedCount += 1;
        return { applied: true, alreadyApplied: false };
      }
    });
    assert.equal(result.complete, false, blockedType);
    assert.equal(result.blockedSequence, 2, blockedType);
    assert.equal(result.blockedEventType, blockedType, blockedType);
    assert.equal(appliedCount, 0, blockedType);
  }
});


test('coordinator blocks an unresolved later mapping before applying an earlier supported event', async () => {
  const photoId = '123e4567-e89b-42d3-a456-426614174005';
  const missingPhotoId = '123e4567-e89b-42d3-a456-426614174006';
  const photoRef = createHmac('sha256', key).update(photoId, 'utf8').digest('hex');
  const missingPhotoRef = createHmac('sha256', key).update(missingPhotoId, 'utf8').digest('hex');
  const { pool } = poolFor({
    events: [{
      sequence: '1',
      event_id: '123e4567-e89b-42d3-a456-426614174010',
      schema_version: 1,
      event_type: 'private_photo_erasure_requested',
      subject_ref: subjectRef,
      resource_ref: photoRef,
      occurred_at: '2026-01-01T00:00:00.000Z',
      received_at: '2026-01-01T00:00:01.000Z'
    }, {
      sequence: '2',
      event_id: '123e4567-e89b-42d3-a456-426614174011',
      schema_version: 1,
      event_type: 'private_photo_erasure_requested',
      subject_ref: subjectRef,
      resource_ref: missingPhotoRef,
      occurred_at: '2026-01-01T00:00:02.000Z',
      received_at: '2026-01-01T00:00:03.000Z'
    }],
    photos: [{ id: photoId, user_id: userId }]
  });
  const applied = [];
  const result = await runPrivateMediaPrivacyRecovery({
    pool, env: isolatedEnv, snapshotLedgerSequence: 0, throughSequence: 2,
    applyEvent: async ({ mapping }) => { applied.push(mapping); return { applied: true }; }
  });
  assert.deepEqual(applied, []);
  assert.deepEqual(result, {
    complete: false,
    processedCount: 0,
    alreadyAppliedCount: 0,
    blockedSequence: 2,
    blockedEventType: 'private_photo_erasure_requested',
    blockedReason: 'mapping_resource_unmatched',
    throughSequence: 2
  });
});

test('coordinator replays subject-only L3 consent withdrawal events', async () => {
  const applied = [];
  const { pool } = poolFor({
    events: [{
      sequence: '1',
      event_id: '123e4567-e89b-42d3-a456-426614174000',
      event_type: 'identity_l3_consent_withdrawn',
      subject_ref: subjectRef,
      resource_ref: null
    }]
  });
  const result = await runPrivateMediaPrivacyRecovery({
    pool,
    env: isolatedEnv,
    snapshotLedgerSequence: 0,
    throughSequence: 1,
    applyEvent: async input => {
      applied.push(input.mapping);
      return { applied: true, alreadyApplied: false, outcome: 'identity_l3_consent_withdrawn' };
    }
  });
  assert.equal(result.complete, true);
  assert.equal(result.processedCount, 1);
  assert.deepEqual(applied, [{
    sequence: '1',
    eventId: '123e4567-e89b-42d3-a456-426614174000',
    eventType: 'identity_l3_consent_withdrawn',
    status: 'matched',
    subjectUserId: userId,
    resourceId: null
  }]);
});


test('coordinator replays subject-only ad consent revocation events', async () => {
  const applied = [];
  const { pool } = poolFor({
    events: [{
      sequence: '1',
      event_id: '123e4567-e89b-42d3-a456-426614174070',
      event_type: 'ad_consent_revoked',
      subject_ref: subjectRef,
      resource_ref: null
    }]
  });
  const result = await runPrivateMediaPrivacyRecovery({
    pool,
    env: isolatedEnv,
    snapshotLedgerSequence: 0,
    throughSequence: 1,
    applyEvent: async input => {
      applied.push(input.mapping);
      return { applied: true, alreadyApplied: false, outcome: 'ad_consent_revoked' };
    }
  });
  assert.equal(result.complete, true);
  assert.equal(result.processedCount, 1);
  assert.deepEqual(applied, [{
    sequence: '1',
    eventId: '123e4567-e89b-42d3-a456-426614174070',
    eventType: 'ad_consent_revoked',
    status: 'matched',
    subjectUserId: userId,
    resourceId: null
  }]);
});


test('coordinator destroys its client after a lost BEGIN acknowledgement', async () => {
  const beginFailure = new Error('coordinator_begin_ack_lost');
  const fixture = poolFor({ beginFailure });
  await assert.rejects(
    runPrivateMediaPrivacyRecovery({
      pool: fixture.pool, env: isolatedEnv, snapshotLedgerSequence: 0, throughSequence: 0
    }),
    /coordinator_begin_ack_lost/
  );
  assert.equal(fixture.calls.includes('ROLLBACK'), false);
  assert.equal(fixture.releasedWith, beginFailure);
});

test('coordinator destroys its client after an ambiguous COMMIT without issuing ROLLBACK', async () => {
  const commitFailure = new Error('coordinator_commit_ack_lost');
  const fixture = poolFor({ commitFailure });
  await assert.rejects(
    runPrivateMediaPrivacyRecovery({
      pool: fixture.pool, env: isolatedEnv, snapshotLedgerSequence: 0, throughSequence: 0
    }),
    /coordinator_commit_ack_lost/
  );
  assert.equal(fixture.calls.includes('ROLLBACK'), false);
  assert.equal(fixture.releasedWith, commitFailure);
});


test('coordinator reports the earliest blocker when an unresolved mapping precedes an unsupported event', async () => {
  const missingPhotoId = '123e4567-e89b-42d3-a456-426614174006';
  const missingPhotoRef = createHmac('sha256', key).update(missingPhotoId, 'utf8').digest('hex');
  const { pool } = poolFor({
    events: [{
      sequence: '1',
      event_id: '123e4567-e89b-42d3-a456-426614174020',
      schema_version: 1,
      event_type: 'private_photo_erasure_requested',
      subject_ref: subjectRef,
      resource_ref: missingPhotoRef,
      occurred_at: '2026-01-01T00:00:00.000Z',
      received_at: '2026-01-01T00:00:01.000Z'
    }, {
      sequence: '2',
      event_id: '123e4567-e89b-42d3-a456-426614174021',
      schema_version: 1,
      event_type: 'account_erasure_requested',
      subject_ref: subjectRef,
      resource_ref: null,
      occurred_at: '2026-01-01T00:00:02.000Z',
      received_at: '2026-01-01T00:00:03.000Z'
    }]
  });
  const applied = [];
  const result = await runPrivateMediaPrivacyRecovery({
    pool, env: isolatedEnv, snapshotLedgerSequence: 0, throughSequence: 2,
    applyEvent: async ({ mapping }) => { applied.push(mapping); return { applied: true }; }
  });
  assert.deepEqual(applied, []);
  assert.deepEqual(result, {
    complete: false,
    processedCount: 0,
    alreadyAppliedCount: 0,
    blockedSequence: 1,
    blockedEventType: 'private_photo_erasure_requested',
    blockedReason: 'mapping_resource_unmatched',
    throughSequence: 2
  });
});


test('coordinator rejects a replay receipt whose sequence does not match its event identity', async () => {
  const missingPhotoId = '123e4567-e89b-42d3-a456-426614174006';
  const missingPhotoRef = createHmac('sha256', key).update(missingPhotoId, 'utf8').digest('hex');
  const event = {
    sequence: '1',
    event_id: '123e4567-e89b-42d3-a456-426614174030',
    schema_version: 1,
    event_type: 'private_photo_erasure_requested',
    subject_ref: subjectRef,
    resource_ref: missingPhotoRef,
    occurred_at: '2026-01-01T00:00:00.000Z',
    received_at: '2026-01-01T00:00:01.000Z'
  };
  const { pool } = poolFor({
    events: [event],
    receipts: [{
      ledger_sequence: '99',
      event_id: event.event_id,
      event_type: event.event_type,
      event_digest: eventDigest(event)
    }]
  });
  await assert.rejects(
    runPrivateMediaPrivacyRecovery({
      pool, env: isolatedEnv, snapshotLedgerSequence: 0, throughSequence: 1
    }),
    /privacy_recovery_replay_receipt_conflict/
  );
});
