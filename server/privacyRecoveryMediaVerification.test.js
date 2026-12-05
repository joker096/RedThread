import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { assertPrivacyRecoveryArchiveEventsMatchStagedRows, verifyPrivateMediaPrivacyRecovery } from './privacyRecoveryMediaVerification.js';

const event = {
  ledger_sequence: '7',
  event_id: '123e4567-e89b-42d3-a456-426614174007',
  schema_version: 1,
  event_type: 'private_photo_erasure_requested',
  subject_ref: 'a'.repeat(64),
  resource_ref: 'b'.repeat(64),
  occurred_at: new Date('2026-11-14T08:00:00.000Z'),
  received_at: new Date('2026-11-14T08:00:01.000Z'),
  receipt_event_type: 'private_photo_erasure_requested',
  effect_event_type: 'private_photo_erasure_requested',
  event_digest: createHash('sha256').update(JSON.stringify([
    '7', '123e4567-e89b-42d3-a456-426614174007', '1',
    'private_photo_erasure_requested', 'a'.repeat(64), 'b'.repeat(64),
    '2026-11-14T08:00:00.000Z', '2026-11-14T08:00:01.000Z'
  ])).digest('hex'),
  outcome_code: 'photo_erasure_queued',
  subject_user_id: '123e4567-e89b-42d3-a456-426614174001',
  resource_id: '123e4567-e89b-42d3-a456-426614174002',
  purge_count: 1
};
const storagePath = '/tmp/123e4567-e89b-42d3-a456-426614174002.jpg';
const pathDigest = createHash('sha256').update(storagePath).digest('hex');
const isolatedEnv = { NODE_ENV: 'test', PRIVACY_RECOVERY_RESTORE_ISOLATED: 'true', PRIVACY_RECOVERY_RESTORE_DATABASE_NAME: 'vow_restore_test', PRIVACY_RECOVERY_RESTORE_DATABASE_ROLE: 'vow_restore_runner', PRIVACY_RECOVERY_RESTORE_CONFIRMATION: 'ISOLATED_RESTORE_ONLY' };
const noPhysicalFilesystem = async () => {};

function makePool({ importRows = [], beyondArchiveRows = [], voiceConsentRows = [], receiptRows = [event], obligations = [{
  ledger_sequence: '7', queue_name: 'private_photo', storage_path_sha256: pathDigest
}], queuePaths = [], voiceQueuePaths = [], completionRows = [{ ledger_sequence: '7', queue_name: 'private_photo', storage_path_sha256: pathDigest }], remainingPhotos = [], livePhotoPaths = [], liveVoicePaths = [], profiles = [{ user_id: event.subject_user_id, photo_urls: [] }], l3ConsentRows = [{ consent_version: 2, withdrawn_at: new Date('2026-11-18T00:00:00.000Z') }], l3TokenRows = [], l3SubmissionRows = [], l3PurgeJobRows = [], l3QueuedObjectRows = [], pendingLedgerIntentRows = [], undeliveredOutboxRows = [], unappliedOperationRows = [], expiredGiftDraftRows = [], giftOrderRows = [], giftVaultRows = [], giftAuditRows = [], giftDraftConsentRows = [], adConsentRows = [], adConsentHistoryRows = [], danglingProfilePhotoUrls = [], withdrawnVoiceMediaRows = [], withdrawnL3MediaRows = [], withdrawnL3TokenRows = [] } = {}) {
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.startsWith('BEGIN TRANSACTION')) return { rows: [] };
      if (sql.includes('SELECT current_database() AS database_name')) return { rows: [{ database_name: 'vow_restore_test', database_role: 'vow_restore_runner' }] };
      if (sql.includes('FROM privacy_recovery_restore_imports')) return { rows: importRows };
      if (sql.includes('FROM pg_roles r')) return { rows: [{
        rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false,
        rolbypassrls: false, rolcanlogin: true, has_role_memberships: false,
        has_relation_write_privileges: false, has_sequence_write_privileges: false,
        has_schema_create_privileges: false, has_database_create_privilege: false
      }] };
      if (sql.includes('FROM privacy_recovery_events e')) return { rows: receiptRows };
      if (sql.includes('FROM privacy_recovery_events WHERE ledger_sequence >')) return { rows: beyondArchiveRows };
      if (sql.includes('AS urls(photo_url)')) return { rows: danglingProfilePhotoUrls };
      if (sql.includes('SELECT storage_path FROM photo_assets')) return { rows: livePhotoPaths.map(storage_path => ({ storage_path })) };
      if (sql.includes('FROM photo_assets')) return { rows: remainingPhotos };
      if (sql.includes('LEFT JOIN profile_voice_intro_consents')) return { rows: withdrawnVoiceMediaRows };
      if (sql.includes('SELECT consent_version, withdrawn_at FROM profile_voice_intro_consents')) {
        return { rows: voiceConsentRows, rowCount: voiceConsentRows.length };
      }
      if (sql.includes('FROM profile_voice_intros')) return { rows: liveVoicePaths.map(storage_path => ({ storage_path })) };
      if (sql.includes('FROM profiles')) return { rows: profiles, rowCount: profiles.length };
      if (sql.includes('expires_at <= statement_timestamp()') && sql.includes('FROM gift_address_drafts')) return { rows: expiredGiftDraftRows };
      if (sql.includes('FROM gift_delivery_orders')) return { rows: giftOrderRows, rowCount: giftOrderRows.length };
      if (sql.includes('FROM gift_address_draft_consent_events')) return { rows: giftDraftConsentRows, rowCount: giftDraftConsentRows.length };
      if (sql.includes('FROM ad_consent_preferences')) return { rows: adConsentRows, rowCount: adConsentRows.length };
      if (sql.includes('FROM ad_consent_history')) return { rows: adConsentHistoryRows, rowCount: adConsentHistoryRows.length };
      if (sql.includes('FROM gift_address_vault_entries')) return { rows: giftVaultRows, rowCount: giftVaultRows.length };
      if (sql.includes('FROM gift_delivery_order_events')) return { rows: giftAuditRows, rowCount: giftAuditRows.length };
      if (sql.includes('FROM gift_address_drafts')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM privacy_recovery_ledger_intents')) return { rows: pendingLedgerIntentRows };
      if (sql.includes('FROM privacy_recovery_ledger_outbox')) return { rows: undeliveredOutboxRows };
      if (sql.includes('FROM privacy_recovery_operations')) return { rows: unappliedOperationRows };
      if (sql.includes('FROM privacy_recovery_replay_purge_obligations')) return { rows: obligations };
      if (sql.includes('FROM privacy_recovery_replay_purge_completions')) return { rows: completionRows };
      if (sql.includes('FROM private_photo_purge_queue')) return { rows: queuePaths.map(storage_path => ({ storage_path })) };
      if (sql.includes('FROM private_voice_intro_purge_queue')) return { rows: voiceQueuePaths.map(storage_path => ({ storage_path })) };
      if (sql.includes('FROM identity_l3_submissions submission')) return { rows: withdrawnL3MediaRows };
      if (sql.includes('FROM identity_l3_upload_tokens token')) return { rows: withdrawnL3TokenRows };
      if (sql.includes('FROM identity_l3_consents')) return { rows: l3ConsentRows, rowCount: l3ConsentRows.length };
      if (sql.includes('FROM identity_l3_upload_tokens')) return { rows: l3TokenRows };
      if (sql.includes('FROM identity_l3_submissions')) return { rows: l3SubmissionRows };
      if (sql.includes('JOIN identity_l3_submissions')) return { rows: l3QueuedObjectRows.map(storage_object_key => ({ storage_object_key })) };
      if (sql.includes('FROM identity_l3_media_purge_jobs')) return { rows: l3PurgeJobRows };
      if (sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
      throw new Error('unexpected_query');
    },
    release() { calls.push('RELEASE'); }
  };
  return { pool: { async connect() { return client; } }, calls };
}

test('post-replay verification confirms archive provenance, receipt, deleted metadata and completed physical purge', async () => {
  const importRows = [{
    manifest_sha256: 'a'.repeat(64), ledger_archive_sha256: 'b'.repeat(64),
    snapshot_ledger_sequence: '6', through_sequence: '7', event_count: 7
  }];
  const { pool, calls } = makePool({ importRows });
  const archiveEvents = Array.from({ length: 6 }, (_, index) => ({
    sequence: index + 1,
    event_id: '123e4567-e89b-42d3-a456-4266141740' + String(index + 1).padStart(2, '0'),
    schema_version: 1,
    event_type: 'private_photo_erasure_requested',
    subject_ref: 'a'.repeat(64),
    resource_ref: 'b'.repeat(64),
    occurred_at: event.occurred_at.toISOString(),
    received_at: event.received_at.toISOString()
  }));
  archiveEvents.push({
    sequence: 7, event_id: event.event_id, schema_version: event.schema_version,
    event_type: event.event_type, subject_ref: event.subject_ref, resource_ref: event.resource_ref,
    occurred_at: event.occurred_at.toISOString(), received_at: event.received_at.toISOString()
  });
  const verifiedLedger = {
    snapshotId: '20261205T120000Z', manifestSha256: 'a'.repeat(64),
    ledgerArchiveSha256: 'b'.repeat(64), snapshotLedgerSequence: 6,
    throughSequence: 7, eventCount: 7, events: archiveEvents
  };
  const result = await verifyPrivateMediaPrivacyRecovery({
    pool, env: isolatedEnv, storageRoots: { private_photo: '/tmp', private_voice_intro: '/tmp', identity_l3_media: '/tmp', identity_l3_temp: '/tmp' }, verifyPhysicalAbsence: noPhysicalFilesystem, verifiedLedger
  });
  assert.deepEqual(result, {
    complete: true,
    archiveProvenance: {
      snapshotId: '20261205T120000Z', manifestSha256: 'a'.repeat(64),
      ledgerArchiveSha256: 'b'.repeat(64), snapshotLedgerSequence: 6,
      throughSequence: 7, eventCount: 7
    },
    verifiedEventCount: 1,
    verifiedPhotoErasureCount: 1,
    verifiedVoiceErasureCount: 0,
    verifiedVoiceConsentWithdrawalCount: 0,
    verifiedGiftAddressDraftWithdrawalCount: 0,
    verifiedGiftOrderConsentWithdrawalCount: 0,
    verifiedAdConsentRevocationCount: 0,
    verifiedPurgeObligationCount: 1,
    verifiedPurgeCompletionCount: 1,
    verifiedPendingLedgerIntentCount: 0,
    verifiedUndeliveredOutboxCount: 0,
    verifiedUnappliedOperationCount: 0,
    throughSequence: 7
  });
  assert.equal(calls.includes('COMMIT'), true);
});

test('verification confirms withdrawn gift address consent and absence of encrypted draft', async () => {
  const orderId = '123e4567-e89b-42d3-a456-426614174020';
  const giftEvent = {
    ...event,
    event_type: 'gift_address_draft_consent_withdrawn',
    resource_ref: 'c'.repeat(64),
    receipt_event_type: 'gift_address_draft_consent_withdrawn',
    effect_event_type: 'gift_address_draft_consent_withdrawn',
    event_digest: createHash('sha256').update(JSON.stringify([
      '7', event.event_id, '1', 'gift_address_draft_consent_withdrawn',
      event.subject_ref, 'c'.repeat(64),
      event.occurred_at.toISOString(), event.received_at.toISOString()
    ])).digest('hex'),
    outcome_code: 'gift_address_draft_consent_withdrawn',
    resource_id: orderId,
    purge_count: 0
  };
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.startsWith('BEGIN TRANSACTION')) return { rows: [] };
      if (sql.includes('FROM privacy_recovery_ledger_intents') ||
          sql.includes('FROM privacy_recovery_ledger_outbox') ||
          sql.includes('FROM privacy_recovery_operations')) return { rows: [] };
      if (sql.includes('SELECT current_database() AS database_name')) return { rows: [{ database_name: 'vow_restore_test', database_role: 'vow_restore_runner' }] };
      if (sql.includes('FROM pg_roles r')) return { rows: [{
        rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false,
        rolbypassrls: false, rolcanlogin: true, has_role_memberships: false,
        has_relation_write_privileges: false, has_column_write_privileges: false,
        has_sequence_write_privileges: false, has_schema_create_privileges: false,
        has_database_create_privilege: false
      }] };
      if (sql.includes('FROM privacy_recovery_events e')) return { rows: [giftEvent] };
      if (sql.includes('FROM profiles p') && sql.includes('unnest')) return { rows: [] };
      if (sql.includes('FROM profile_voice_intros intro')) return { rows: [] };
      if (sql.includes('FROM identity_l3_upload_tokens token')) return { rows: [] };
      if (sql.includes('FROM gift_delivery_orders')) return { rows: [{ recipient_id: event.subject_user_id }], rowCount: 1 };
      if (sql.includes('FROM gift_address_draft_consent_events')) return { rows: [{ action: 'withdrawn' }], rowCount: 1 };
      if (sql.includes('FROM gift_address_drafts')) return { rows: [], rowCount: 0 };
      if (sql.includes('SELECT storage_path FROM photo_assets')) return { rows: [] };
      if (sql.includes('SELECT storage_path FROM profile_voice_intros')) return { rows: [] };
      if (sql.includes('SELECT storage_path FROM private_photo_purge_queue')) return { rows: [] };
      if (sql.includes('SELECT storage_path FROM private_voice_intro_purge_queue')) return { rows: [] };
      if (sql.includes('JOIN identity_l3_submissions')) return { rows: [] };
      if (sql.includes('FROM privacy_recovery_replay_purge_obligations')) return { rows: [] };
      if (sql.includes('FROM privacy_recovery_replay_purge_completions')) return { rows: [] };
      if (sql.includes('FROM private_photo_purge_queue')) return { rows: [] };
      if (sql.includes('FROM private_voice_intro_purge_queue')) return { rows: [] };
      if (sql.includes('FROM identity_l3_submissions')) return { rows: [] };
      if (sql.includes('FROM identity_l3_media_purge_jobs')) return { rows: [] };
      if (sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
      throw new Error('unexpected_query:' + sql);
    },
    release() {}
  };
  const result = await verifyPrivateMediaPrivacyRecovery({
    pool: { async connect() { return client; } },
    env: isolatedEnv,
    storageRoots: {},
    snapshotLedgerSequence: 6,
    throughSequence: 7,
    verifyPhysicalAbsence: async () => {}
  });
  assert.equal(result.complete, true);
  assert.equal(result.verifiedGiftAddressDraftWithdrawalCount, 1);
  assert.equal(calls.some(sql => sql.includes('FROM gift_address_drafts')), true);
});

test('verification confirms gift order consent withdrawal, vault removal and payment-safe terminal state', async () => {
  const orderId = '123e4567-e89b-42d3-a456-426614174040';
  const occurredAt = new Date('2026-11-14T08:00:00.000Z');
  const giftEvent = {
    ...event,
    event_type: 'gift_order_consent_withdrawn',
    resource_ref: 'c'.repeat(64),
    receipt_event_type: 'gift_order_consent_withdrawn',
    effect_event_type: 'gift_order_consent_withdrawn',
    event_digest: createHash('sha256').update(JSON.stringify([
      '7', event.event_id, '1', 'gift_order_consent_withdrawn',
      event.subject_ref, 'c'.repeat(64),
      occurredAt.toISOString(), event.received_at.toISOString()
    ])).digest('hex'),
    outcome_code: 'gift_order_consent_withdrawn',
    occurred_at: occurredAt,
    resource_id: orderId,
    purge_count: 0
  };
  const { pool, calls } = makePool({
    receiptRows: [giftEvent],
    obligations: [],
    completionRows: [],
    profiles: [],
    giftOrderRows: [{
      recipient_id: event.subject_user_id,
      status: 'cancelled',
      consent_withdrawn_at: occurredAt,
      address_vault_ref: null,
      address_verified_at: null,
      payment_status: 'voided'
    }],
    giftVaultRows: [],
    giftDraftConsentRows: [{ action: 'withdrawn' }],
    giftAuditRows: [{
      event_type: 'consent_withdrawn',
      from_status: 'address_verified',
      to_status: 'cancelled'
    }]
  });
  const result = await verifyPrivateMediaPrivacyRecovery({
    pool, env: isolatedEnv,
    storageRoots: {
      private_photo: '/tmp', private_voice_intro: '/tmp',
      identity_l3_media: '/tmp', identity_l3_temp: '/tmp'
    },
    verifyPhysicalAbsence: noPhysicalFilesystem,
    snapshotLedgerSequence: 6,
    throughSequence: 7
  });
  assert.equal(result.complete, true);
  assert.equal(result.verifiedGiftOrderConsentWithdrawalCount, 1);
  assert.equal(calls.some(sql => sql.includes('FROM gift_address_vault_entries')), true);
  assert.equal(calls.some(sql => sql.includes("event_type = 'consent_withdrawn'")), true);
});

test('verification rejects a gift order whose nested draft consent is still granted', async () => {
  const orderId = '123e4567-e89b-42d3-a456-426614174041';
  const occurredAt = new Date('2026-11-14T08:00:00.000Z');
  const giftEvent = {
    ...event,
    event_type: 'gift_order_consent_withdrawn',
    resource_ref: 'c'.repeat(64),
    receipt_event_type: 'gift_order_consent_withdrawn',
    effect_event_type: 'gift_order_consent_withdrawn',
    event_digest: createHash('sha256').update(JSON.stringify([
      '7', event.event_id, '1', 'gift_order_consent_withdrawn',
      event.subject_ref, 'c'.repeat(64),
      occurredAt.toISOString(), event.received_at.toISOString()
    ])).digest('hex'),
    outcome_code: 'gift_order_consent_withdrawn',
    occurred_at: occurredAt,
    resource_id: orderId,
    purge_count: 0
  };
  const { pool } = makePool({
    receiptRows: [giftEvent],
    obligations: [],
    completionRows: [],
    profiles: [],
    giftOrderRows: [{
      recipient_id: event.subject_user_id,
      status: 'cancelled',
      consent_withdrawn_at: occurredAt,
      address_vault_ref: null,
      address_verified_at: null,
      payment_status: 'voided'
    }],
    giftVaultRows: [],
    giftDraftConsentRows: [{ action: 'granted' }],
    giftAuditRows: [{
      event_type: 'consent_withdrawn',
      from_status: 'address_verified',
      to_status: 'cancelled'
    }]
  });
  await assert.rejects(
    verifyPrivateMediaPrivacyRecovery({
      pool, env: isolatedEnv,
      storageRoots: {
        private_photo: '/tmp', private_voice_intro: '/tmp',
        identity_l3_media: '/tmp', identity_l3_temp: '/tmp'
      },
      verifyPhysicalAbsence: noPhysicalFilesystem,
      snapshotLedgerSequence: 6, throughSequence: 7
    }),
    /privacy_recovery_verification_gift_order_address_draft_consent_active/
  );
});

test('verification confirms ad consent is fully revoked and immutable history is appended', async () => {
  const occurredAt = new Date('2026-11-14T08:00:00.000Z');
  const adEvent = {
    ...event,
    event_type: 'ad_consent_revoked',
    resource_ref: null,
    receipt_event_type: 'ad_consent_revoked',
    effect_event_type: 'ad_consent_revoked',
    event_digest: createHash('sha256').update(JSON.stringify([
      '7', event.event_id, '1', 'ad_consent_revoked',
      event.subject_ref, null,
      occurredAt.toISOString(), event.received_at.toISOString()
    ])).digest('hex'),
    outcome_code: 'ad_consent_revoked',
    occurred_at: occurredAt,
    resource_id: null,
    purge_count: 0
  };
  const allOff = {
    adsConsent: false,
    dateOffersConsent: false,
    weddingOffersConsent: false,
    marriagePlanningOptIn: false,
    categoryConsents: {}
  };
  const { pool, calls } = makePool({
    receiptRows: [adEvent],
    obligations: [],
    completionRows: [],
    profiles: [],
    adConsentRows: [{
      ads_consent: false,
      date_offers_consent: false,
      wedding_offers_consent: false,
      marriage_planning_opt_in: false,
      category_consents: {},
      consent_version: 1
    }],
    adConsentHistoryRows: [{ preferences: allOff, consent_version: 1 }]
  });
  const result = await verifyPrivateMediaPrivacyRecovery({
    pool, env: isolatedEnv,
    storageRoots: {
      private_photo: '/tmp', private_voice_intro: '/tmp',
      identity_l3_media: '/tmp', identity_l3_temp: '/tmp'
    },
    verifyPhysicalAbsence: noPhysicalFilesystem,
    snapshotLedgerSequence: 6,
    throughSequence: 7
  });
  assert.equal(result.complete, true);
  assert.equal(result.verifiedAdConsentRevocationCount, 1);
  assert.ok(calls.some(sql => sql.includes('FROM ad_consent_preferences')));
  assert.ok(calls.some(sql => sql.includes('FROM ad_consent_history')));
});

test('verification rejects resource references on subject-only ad consent events', async () => {
  const adEvent = {
    ...event,
    event_type: 'ad_consent_revoked',
    resource_ref: 'c'.repeat(64),
    receipt_event_type: 'ad_consent_revoked',
    effect_event_type: 'ad_consent_revoked',
    event_digest: createHash('sha256').update(JSON.stringify([
      '7', event.event_id, '1', 'ad_consent_revoked',
      event.subject_ref, 'c'.repeat(64),
      event.occurred_at.toISOString(), event.received_at.toISOString()
    ])).digest('hex'),
    outcome_code: 'ad_consent_revoked',
    resource_id: null,
    purge_count: 0
  };
  const { pool, calls } = makePool({
    receiptRows: [adEvent], obligations: [], completionRows: [], profiles: []
  });
  await assert.rejects(
    verifyPrivateMediaPrivacyRecovery({
      pool, env: isolatedEnv,
      storageRoots: {
        private_photo: '/tmp', private_voice_intro: '/tmp',
        identity_l3_media: '/tmp', identity_l3_temp: '/tmp'
      },
      verifyPhysicalAbsence: noPhysicalFilesystem,
      snapshotLedgerSequence: 6, throughSequence: 7
    }),
    /privacy_recovery_verification_effect_missing/
  );
  assert.equal(calls.includes('ROLLBACK'), true);
  assert.equal(calls.includes('COMMIT'), false);
});

test('verification blocks media retained under a withdrawn or stale voice/L3 consent', async () => {
  const base = {
    env: isolatedEnv,
    storageRoots: {
      private_photo: '/tmp', private_voice_intro: '/tmp',
      identity_l3_media: '/tmp', identity_l3_temp: '/tmp'
    },
    verifyPhysicalAbsence: noPhysicalFilesystem,
    snapshotLedgerSequence: 6,
    throughSequence: 7
  };
  for (const [rows, error] of [
    [[{ id: 'voice-intro' }], /privacy_recovery_verification_voice_media_without_active_consent/],
    [[{ id: 'l3-submission' }], /privacy_recovery_verification_l3_media_without_active_consent/],
    [[{ id: 'l3-token' }], /privacy_recovery_verification_l3_upload_token_without_active_consent/]
  ]) {
    const options = error.source.includes('voice_media')
      ? { withdrawnVoiceMediaRows: rows }
      : error.source.includes('l3_upload_token')
        ? { withdrawnL3TokenRows: rows } : { withdrawnL3MediaRows: rows };
    const { pool, calls } = makePool(options);
    await assert.rejects(
      verifyPrivateMediaPrivacyRecovery({ pool, ...base }),
      error
    );
    assert.equal(calls.includes('ROLLBACK'), true);
    assert.equal(calls.includes('COMMIT'), false);
  }
});

test('verification blocks activation when a profile URL has no matching private photo asset', async () => {
  const { pool, calls } = makePool({
    danglingProfilePhotoUrls: [{
      user_id: event.subject_user_id,
      photo_url: '/api/photos/123e4567-e89b-42d3-a456-426614174099'
    }]
  });
  await assert.rejects(
    verifyPrivateMediaPrivacyRecovery({
      pool, env: isolatedEnv,
      storageRoots: {
        private_photo: '/tmp', private_voice_intro: '/tmp',
        identity_l3_media: '/tmp', identity_l3_temp: '/tmp'
      },
      verifyPhysicalAbsence: noPhysicalFilesystem,
      snapshotLedgerSequence: 6, throughSequence: 7
    }),
    /privacy_recovery_verification_profile_photo_reference_missing/
  );
  assert.equal(calls.includes('ROLLBACK'), true);
  assert.equal(calls.includes('COMMIT'), false);
});

test('verification rejects a partially populated purge obligation set even when the queue is empty', async () => {
  const { pool, calls } = makePool({ obligations: [], queuePaths: [], completionRows: [] });
  await assert.rejects(
    verifyPrivateMediaPrivacyRecovery({ pool, env: isolatedEnv, storageRoots: { private_photo: '/tmp', private_voice_intro: '/tmp', identity_l3_media: '/tmp', identity_l3_temp: '/tmp' }, verifyPhysicalAbsence: noPhysicalFilesystem, snapshotLedgerSequence: 6, throughSequence: 7 }),
    /privacy_recovery_verification_purge_obligation_missing/
  );
  assert.equal(calls.includes('ROLLBACK'), true);
  assert.equal(calls.includes('COMMIT'), false);
});

test('verification fails closed when a purge obligation has no immutable completion receipt', async () => {
  const { pool, calls } = makePool({ completionRows: [] });
  await assert.rejects(
    verifyPrivateMediaPrivacyRecovery({ pool, env: isolatedEnv, storageRoots: { private_photo: '/tmp', private_voice_intro: '/tmp', identity_l3_media: '/tmp', identity_l3_temp: '/tmp' }, verifyPhysicalAbsence: noPhysicalFilesystem, snapshotLedgerSequence: 6, throughSequence: 7 }),
    /privacy_recovery_verification_purge_completion_missing/
  );
  assert.equal(calls.includes('ROLLBACK'), true);
  assert.equal(calls.includes('COMMIT'), false);
});


test('verification refuses activation while a purge obligation remains in the operational queue', async () => {
  const { pool, calls } = makePool({ queuePaths: [storagePath] });
  await assert.rejects(
    verifyPrivateMediaPrivacyRecovery({ pool, env: isolatedEnv, storageRoots: { private_photo: '/tmp', private_voice_intro: '/tmp', identity_l3_media: '/tmp', identity_l3_temp: '/tmp' }, verifyPhysicalAbsence: noPhysicalFilesystem, snapshotLedgerSequence: 6, throughSequence: 7 }),
    /privacy_recovery_verification_purge_still_queued/
  );
  assert.equal(calls.includes('ROLLBACK'), true);
  assert.equal(calls.includes('COMMIT'), false);
});

test('verification refuses activation while a restored gift-address draft has expired', async () => {
  const { pool, calls } = makePool({
    expiredGiftDraftRows: [{ order_id: '123e4567-e89b-42d3-a456-426614174030' }]
  });
  await assert.rejects(
    verifyPrivateMediaPrivacyRecovery({
      pool, env: isolatedEnv,
      storageRoots: { private_photo: '/tmp', private_voice_intro: '/tmp', identity_l3_media: '/tmp', identity_l3_temp: '/tmp' },
      verifyPhysicalAbsence: noPhysicalFilesystem,
      snapshotLedgerSequence: 6, throughSequence: 7
    }),
    /privacy_recovery_verification_expired_gift_address_draft_remains/
  );
  assert.equal(calls.includes('ROLLBACK'), true);
  assert.equal(calls.includes('COMMIT'), false);
});

test('verification refuses activation while any unrelated private-media purge queue remains pending', async () => {
  const { pool, calls } = makePool({ queuePaths: ['/tmp/' + '123e4567-e89b-42d3-a456-426614174099' + '.jpg'] });
  await assert.rejects(
    verifyPrivateMediaPrivacyRecovery({
      pool, env: isolatedEnv,
      storageRoots: { private_photo: '/tmp', private_voice_intro: '/tmp', identity_l3_media: '/tmp', identity_l3_temp: '/tmp' },
      verifyPhysicalAbsence: noPhysicalFilesystem,
      snapshotLedgerSequence: 6, throughSequence: 7
    }),
    /privacy_recovery_verification_purge_queue_not_empty/
  );
  assert.equal(calls.includes('ROLLBACK'), true);
  assert.equal(calls.includes('COMMIT'), false);
});

test('recovery verification blocks outstanding Ledger intents, outbox rows and ACK-gated operations', async () => {
  const cases = [
    [{ pendingLedgerIntentRows: [{ event_id: 'intent-pending' }] }, /privacy_recovery_verification_ledger_intents_pending/],
    [{ undeliveredOutboxRows: [{ event_id: 'outbox-pending' }] }, /privacy_recovery_verification_ledger_outbox_pending/],
    [{ unappliedOperationRows: [{ operation_id: 'operation-pending' }] }, /privacy_recovery_verification_ack_gated_operations_pending/]
  ];
  for (const [options, expected] of cases) {
    const { pool, calls } = makePool(options);
    await assert.rejects(
      verifyPrivateMediaPrivacyRecovery({
        pool, env: isolatedEnv,
        storageRoots: {
          private_photo: '/tmp', private_voice_intro: '/tmp',
          identity_l3_media: '/tmp', identity_l3_temp: '/tmp'
        },
        verifyPhysicalAbsence: noPhysicalFilesystem,
        snapshotLedgerSequence: 6, throughSequence: 7
      }),
      expected
    );
    assert.equal(calls.includes('ROLLBACK'), true);
    assert.equal(calls.includes('COMMIT'), false);
  }
});

test('verification rejects a missing receipt or changed event digest', async () => {
  const missingReceipt = { ...event, event_digest: null, receipt_event_type: null, outcome_code: null };
  const { pool } = makePool({ receiptRows: [missingReceipt] });
  await assert.rejects(
    verifyPrivateMediaPrivacyRecovery({ pool, env: isolatedEnv, storageRoots: { private_photo: '/tmp', private_voice_intro: '/tmp', identity_l3_media: '/tmp', identity_l3_temp: '/tmp' }, verifyPhysicalAbsence: noPhysicalFilesystem, snapshotLedgerSequence: 6, throughSequence: 7 }),
    /privacy_recovery_verification_receipt_mismatch/
  );
});

test('verification rejects remaining photo metadata and stale profile visibility', async () => {
  const { pool: remainingPool } = makePool({ remainingPhotos: [{ id: event.resource_id }] });
  await assert.rejects(
    verifyPrivateMediaPrivacyRecovery({ pool: remainingPool, env: isolatedEnv, snapshotLedgerSequence: 6, throughSequence: 7 }),
    /privacy_recovery_verification_photo_metadata_remains/
  );
  const { pool: staleUrlPool } = makePool({
    profiles: [{ user_id: event.subject_user_id, photo_urls: ['/api/photos/' + event.resource_id] }]
  });
  await assert.rejects(
    verifyPrivateMediaPrivacyRecovery({ pool: staleUrlPool, env: isolatedEnv, snapshotLedgerSequence: 6, throughSequence: 7 }),
    /privacy_recovery_verification_photo_visibility_remains/
  );
});


function makeVoiceConsentEvent(purgeCount) {
  return {
    ...event,
    event_type: 'voice_intro_consent_withdrawn',
    resource_ref: null,
    receipt_event_type: 'voice_intro_consent_withdrawn',
    effect_event_type: 'voice_intro_consent_withdrawn',
    event_digest: createHash('sha256').update(JSON.stringify([
      '7', event.event_id, '1', 'voice_intro_consent_withdrawn',
      event.subject_ref, null, event.occurred_at.toISOString(), event.received_at.toISOString()
    ])).digest('hex'),
    outcome_code: 'voice_intro_consent_withdrawn',
    resource_id: null,
    purge_count: purgeCount
  };
}

test('voice-consent withdrawal verification accepts multiple purged voice intros', async () => {
  const voiceEvent = makeVoiceConsentEvent(2);
  const obligations = [
    { ledger_sequence: '7', queue_name: 'private_voice_intro', storage_path_sha256: 'e'.repeat(64) },
    { ledger_sequence: '7', queue_name: 'private_voice_intro', storage_path_sha256: 'f'.repeat(64) }
  ];
  const { pool, calls } = makePool({
    voiceConsentRows: [{ consent_version: 1, withdrawn_at: new Date('2026-11-18T00:00:00.000Z') }],
    receiptRows: [voiceEvent],
    obligations,
    completionRows: obligations,
    profiles: []
  });
  const result = await verifyPrivateMediaPrivacyRecovery({
    pool, env: isolatedEnv,
    storageRoots: {
      private_photo: '/tmp', private_voice_intro: '/tmp',
      identity_l3_media: '/tmp', identity_l3_temp: '/tmp'
    },
    verifyPhysicalAbsence: noPhysicalFilesystem,
    snapshotLedgerSequence: 6, throughSequence: 7
  });
  assert.equal(result.complete, true);
  assert.equal(result.verifiedPurgeObligationCount, 2);
  assert.equal(result.verifiedPurgeCompletionCount, 2);
  assert.equal(calls.includes('COMMIT'), true);
});

function makeL3Event(purgeCount) {
  const l3Event = {
    ...event,
    event_type: 'identity_l3_consent_withdrawn',
    resource_ref: null,
    receipt_event_type: 'identity_l3_consent_withdrawn',
    effect_event_type: 'identity_l3_consent_withdrawn',
    event_digest: createHash('sha256').update(JSON.stringify([
      '7', event.event_id, '1', 'identity_l3_consent_withdrawn',
      event.subject_ref, null, event.occurred_at.toISOString(), event.received_at.toISOString()
    ])).digest('hex'),
    outcome_code: 'identity_l3_consent_withdrawn',
    resource_id: null,
    purge_count: purgeCount
  };
  return l3Event;
}

test('L3 verification accepts zero retained media purge obligations', async () => {
  const l3Event = makeL3Event(0);
  const { pool, calls } = makePool({
    receiptRows: [l3Event],
    obligations: [],
    completionRows: [],
    profiles: [],
    l3ConsentRows: [{ consent_version: 2, withdrawn_at: new Date('2026-11-18T00:00:00.000Z') }]
  });
  const result = await verifyPrivateMediaPrivacyRecovery({
    pool, env: isolatedEnv, storageRoots: { private_photo: '/tmp', private_voice_intro: '/tmp', identity_l3_media: '/tmp', identity_l3_temp: '/tmp' }, verifyPhysicalAbsence: noPhysicalFilesystem, snapshotLedgerSequence: 6, throughSequence: 7
  });
  assert.equal(result.complete, true);
  assert.equal(result.verifiedEventCount, 1);
  assert.equal(result.verifiedPurgeObligationCount, 0);
  assert.equal(result.verifiedPurgeCompletionCount, 0);
  assert.equal(calls.includes('COMMIT'), true);
});

test('L3 verification rejects an outstanding purge job even when obligation receipts exist', async () => {
  const l3Event = makeL3Event(1);
  const obligation = {
    ledger_sequence: '7',
    queue_name: 'identity_l3_media',
    storage_path_sha256: 'c'.repeat(64)
  };
  const { pool, calls } = makePool({
    receiptRows: [l3Event],
    obligations: [obligation],
    completionRows: [obligation],
    profiles: [],
    l3ConsentRows: [{ consent_version: 2, withdrawn_at: new Date('2026-11-18T00:00:00.000Z') }],
    l3PurgeJobRows: [{ id: '123e4567-e89b-42d3-a456-426614174009' }]
  });
  await assert.rejects(
    verifyPrivateMediaPrivacyRecovery({
      pool, env: isolatedEnv,
      storageRoots: { private_photo: '/tmp', private_voice_intro: '/tmp', identity_l3_media: '/tmp', identity_l3_temp: '/tmp' },
      verifyPhysicalAbsence: noPhysicalFilesystem,
      snapshotLedgerSequence: 6, throughSequence: 7
    }),
    /privacy_recovery_verification_identity_l3_purge_incomplete/
  );
  assert.equal(calls.includes('ROLLBACK'), true);
  assert.equal(calls.includes('COMMIT'), false);
});

test('L3 verification accepts multiple purge obligations and matching completion receipts', async () => {
  const l3Event = makeL3Event(2);
  const obligations = [
    { ledger_sequence: '7', queue_name: 'identity_l3_media', storage_path_sha256: 'c'.repeat(64) },
    { ledger_sequence: '7', queue_name: 'identity_l3_media', storage_path_sha256: 'd'.repeat(64) }
  ];
  const { pool, calls } = makePool({
    receiptRows: [l3Event],
    obligations,
    completionRows: obligations,
    profiles: [],
    l3ConsentRows: [{ consent_version: 2, withdrawn_at: new Date('2026-11-18T00:00:00.000Z') }]
  });
  const result = await verifyPrivateMediaPrivacyRecovery({
    pool, env: isolatedEnv, storageRoots: { private_photo: '/tmp', private_voice_intro: '/tmp', identity_l3_media: '/tmp', identity_l3_temp: '/tmp' }, verifyPhysicalAbsence: noPhysicalFilesystem, snapshotLedgerSequence: 6, throughSequence: 7
  });
  assert.equal(result.complete, true);
  assert.equal(result.verifiedPurgeObligationCount, 2);
  assert.equal(result.verifiedPurgeCompletionCount, 2);
  assert.equal(calls.includes('COMMIT'), true);
});

test('verification is restricted to explicitly isolated non-production restores', async () => {
  const { pool, calls } = makePool();
  await assert.rejects(
    verifyPrivateMediaPrivacyRecovery({
      pool, env: { ...isolatedEnv, NODE_ENV: 'production' },
      snapshotLedgerSequence: 6, throughSequence: 7
    }),
    /privacy_recovery_verification_requires_isolated_restore/
  );
  assert.equal(calls.length, 0);
});


test('verification destroys its client after a lost BEGIN acknowledgement without issuing ROLLBACK', async () => {
  const calls = [];
  let releasedWith = null;
  const failure = new Error('begin_acknowledgement_lost');
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.startsWith('BEGIN TRANSACTION')) throw failure;
      throw new Error('unexpected_query_after_failed_begin');
    },
    release(error) { releasedWith = error || null; }
  };
  await assert.rejects(
    verifyPrivateMediaPrivacyRecovery({
      pool: { async connect() { return client; } },
      env: isolatedEnv,
      storageRoots: {},
      snapshotLedgerSequence: 0,
      throughSequence: 0
    }),
    /begin_acknowledgement_lost/
  );
  assert.deepEqual(calls, ['BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY']);
  assert.equal(releasedWith, failure);
});

test('verification destroys its client after an ambiguous COMMIT without issuing ROLLBACK', async () => {
  const { pool, calls } = makePool();
  const originalConnect = pool.connect.bind(pool);
  const failure = new Error('verification_commit_ack_lost');
  let releasedWith = null;
  pool.connect = async () => {
    const client = await originalConnect();
    const originalQuery = client.query.bind(client);
    client.query = async sql => {
      if (sql === 'COMMIT') {
        calls.push('COMMIT_ATTEMPT');
        throw failure;
      }
      return originalQuery(sql);
    };
    client.release = error => { calls.push('RELEASE'); releasedWith = error || null; };
    return client;
  };
  await assert.rejects(
    verifyPrivateMediaPrivacyRecovery({
      pool, env: isolatedEnv,
      storageRoots: {
        private_photo: '/tmp', private_voice_intro: '/tmp',
        identity_l3_media: '/tmp', identity_l3_temp: '/tmp'
      },
      verifyPhysicalAbsence: noPhysicalFilesystem,
      snapshotLedgerSequence: 6,
      throughSequence: 7
    }),
    /verification_commit_ack_lost/
  );
  assert.equal(calls.includes('COMMIT_ATTEMPT'), true);
  assert.equal(calls.includes('ROLLBACK'), false);
  assert.equal(releasedWith, failure);
});

test('archive provenance binds every staged sequence and canonical event field', () => {
  const archiveEvents = [
    { sequence: 1, event_id: '123e4567-e89b-42d3-a456-426614174000', schema_version: 1,
      event_type: 'private_photo_erasure_requested', subject_ref: 'a'.repeat(64), resource_ref: null,
      occurred_at: '2026-11-30T12:00:00.000Z', received_at: '2026-11-30T12:00:01.000Z' },
    { sequence: 2, event_id: '123e4567-e89b-42d3-a456-426614174001', schema_version: 1,
      event_type: 'voice_intro_erasure_requested', subject_ref: 'b'.repeat(64), resource_ref: 'c'.repeat(64),
      occurred_at: '2026-11-30T12:01:00.000Z', received_at: '2026-11-30T12:01:01.000Z' }
  ];
  const stagedRows = archiveEvents.slice(1).map(event => ({
    ledger_sequence: String(event.sequence), ...event,
    event_id: event.event_id.toUpperCase()
  }));
  assert.deepEqual(assertPrivacyRecoveryArchiveEventsMatchStagedRows({
    snapshotLedgerSequence: 1, throughSequence: 2, archiveEvents, stagedRows
  }), { verifiedArchiveEventCount: 2, verifiedStagedEventCount: 1 });
  assert.throws(() => assertPrivacyRecoveryArchiveEventsMatchStagedRows({
    snapshotLedgerSequence: 1, throughSequence: 2, archiveEvents,
    stagedRows: [{ ...stagedRows[0], subject_ref: 'd'.repeat(64) }]
  }), /privacy_recovery_verification_archive_event_mismatch/);
  assert.throws(() => assertPrivacyRecoveryArchiveEventsMatchStagedRows({
    snapshotLedgerSequence: 1, throughSequence: 2, archiveEvents, stagedRows: []
  }), /privacy_recovery_verification_archive_range_mismatch/);
});

test('final verifier rejects missing or mismatched durable import provenance', async () => {
  const verifiedLedger = {
    snapshotId: '20261205T120000Z', manifestSha256: 'a'.repeat(64),
    ledgerArchiveSha256: 'b'.repeat(64), snapshotLedgerSequence: 6,
    throughSequence: 7, eventCount: 7, events: Array.from({ length: 7 }, (_, index) => ({
      sequence: index + 1,
      event_id: '123e4567-e89b-42d3-a456-4266141740' + String(index + 1).padStart(2, '0'),
      schema_version: 1, event_type: 'private_photo_erasure_requested',
      subject_ref: 'a'.repeat(64), resource_ref: 'b'.repeat(64),
      occurred_at: event.occurred_at.toISOString(), received_at: event.received_at.toISOString()
    }))
  };
  for (const importRows of [
    [],
    [{ manifest_sha256: 'f'.repeat(64), ledger_archive_sha256: 'b'.repeat(64),
       snapshot_ledger_sequence: '6', through_sequence: '7', event_count: 7 }]
  ]) {
    const { pool } = makePool({ importRows });
    await assert.rejects(verifyPrivateMediaPrivacyRecovery({
      pool, env: isolatedEnv, verifiedLedger,
      storageRoots: { private_photo: '/tmp', private_voice_intro: '/tmp', identity_l3_media: '/tmp', identity_l3_temp: '/tmp' },
      verifyPhysicalAbsence: noPhysicalFilesystem
    }), /privacy_recovery_verification_import_provenance_missing_or_mismatched/);
  }
});

