import pg from 'pg';
import { createHash } from 'node:crypto';
import { resolvePrivacyRecoveryMappings } from './privacyRecoveryMapping.js';
import { applyPrivateMediaPrivacyRecoveryEvent } from './privacyRecoveryMediaExecutor.js';
import { assertPrivacyRecoveryReplayTarget, assertPrivacyRecoveryRestoreTargetConfig } from './privacyRecoveryTargetGuard.js';

const { Pool } = pg;
const SUPPORTED_PRIVACY_EVENTS = new Set([
  'private_photo_erasure_requested',
  'voice_intro_erasure_requested',
  'voice_intro_consent_withdrawn',
  'identity_l3_consent_withdrawn',
  'gift_address_draft_consent_withdrawn',
  'gift_order_consent_withdrawn',
  'ad_consent_revoked'
]);

function assertIsolatedRestore(env) {
  if (env.NODE_ENV === 'production' || env.PRIVACY_RECOVERY_RESTORE_ISOLATED !== 'true') {
    throw new Error('privacy_recovery_executor_requires_isolated_restore');
  }
  assertPrivacyRecoveryRestoreTargetConfig(env);
  if (typeof env.PRIVACY_RECOVERY_LEDGER_PSEUDONYM_KEY !== 'string' ||
      env.PRIVACY_RECOVERY_LEDGER_PSEUDONYM_KEY.length < 32) {
    throw new Error('privacy_recovery_executor_pseudonym_key_required');
  }
}

function canonicalEventDigest(event) {
  const canonical = [
    String(event.sequence), event.event_id, String(event.schema_version), event.event_type,
    String(event.subject_ref).toLowerCase(), event.resource_ref?.toLowerCase() ?? null,
    new Date(event.occurred_at).toISOString(), new Date(event.received_at).toISOString()
  ];
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function validateWatermarks(snapshotLedgerSequence, throughSequence) {
  if (!Number.isSafeInteger(snapshotLedgerSequence) || snapshotLedgerSequence < 0 ||
      !Number.isSafeInteger(throughSequence) || throughSequence < snapshotLedgerSequence) {
    throw new TypeError('privacy_recovery_executor_watermark_invalid');
  }
}

/**
 * Replays only the first supported private-media event run in ledger order.
 * Events are individually atomic and resumable through immutable receipts.
 * The caller must keep all restored services/workers/webhooks/egress disabled.
 */
export async function runPrivateMediaPrivacyRecovery({
  pool,
  env = process.env,
  snapshotLedgerSequence,
  throughSequence,
  photoStorageRoot,
  voiceStorageRoot,
  applyEvent = applyPrivateMediaPrivacyRecoveryEvent
}) {
  assertIsolatedRestore(env);
  validateWatermarks(snapshotLedgerSequence, throughSequence);
  if (!pool || typeof pool.connect !== 'function') throw new TypeError('privacy_recovery_executor_pool_required');

  const client = await pool.connect();
  let transactionOpen = false;
  let commitAttempted = false;
  let releaseError;
  let events;
  let mappings;
  let replayReceipts = [];
  try {
    transactionOpen = true; // BEGIN may have reached PostgreSQL even if its acknowledgement is lost.
    try { await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'); }
    catch (error) { releaseError = error; throw error; }
    await assertPrivacyRecoveryReplayTarget(client, env);
    const staged = await client.query(
      `SELECT ledger_sequence AS sequence, event_id, schema_version, event_type, subject_ref, resource_ref,
                occurred_at, received_at
         FROM privacy_recovery_events
        WHERE ledger_sequence > $1 AND ledger_sequence <= $2
        ORDER BY ledger_sequence ASC`,
      [snapshotLedgerSequence, throughSequence]
    );
    events = staged.rows || [];
    const expectedCount = throughSequence - snapshotLedgerSequence;
    if (events.length !== expectedCount) throw new Error('privacy_recovery_executor_sequence_range_incomplete');
    for (let index = 0; index < events.length; index += 1) {
      if (Number(events[index].sequence) !== snapshotLedgerSequence + index + 1) {
        throw new Error('privacy_recovery_executor_sequence_gap');
      }
    }

    const [users, voiceIntros, photos, giftOrders] = await Promise.all([
      client.query('SELECT id FROM users'),
      client.query('SELECT id, user_id FROM profile_voice_intros'),
      client.query('SELECT id, user_id FROM photo_assets'),
      client.query('SELECT id, recipient_id AS user_id FROM gift_delivery_orders')
    ]);
    mappings = resolvePrivacyRecoveryMappings({
      events,
      pseudonymKey: env.PRIVACY_RECOVERY_LEDGER_PSEUDONYM_KEY,
      users: users.rows || [],
      voiceIntros: voiceIntros.rows || [],
      photos: photos.rows || [],
      giftOrders: giftOrders.rows || []
    });
    const unresolvedMappings = mappings.filter(mapping => mapping.status !== 'matched');
    if (unresolvedMappings.length) {
      const receipts = await client.query(
        `SELECT ledger_sequence, event_id, event_digest, event_type
           FROM privacy_recovery_replay_receipts
          WHERE ledger_sequence = ANY($1::bigint[])
             OR event_id = ANY($2::uuid[])
          ORDER BY ledger_sequence`,
        [
          unresolvedMappings.map(mapping => Number(mapping.sequence)),
          unresolvedMappings.map(mapping => mapping.eventId)
        ]
      );
      replayReceipts = receipts.rows || [];
    }
    commitAttempted = true;
    await client.query('COMMIT');
    transactionOpen = false;
    commitAttempted = false;
  } catch (error) {
    if (commitAttempted || releaseError) releaseError ||= error;
    else if (transactionOpen) {
      try { await client.query('ROLLBACK'); }
      catch (rollbackError) { releaseError = rollbackError; }
    }
    throw error;
  } finally {
    client.release(releaseError);
  }

  // Validate the entire ordered range before the first write. A supported
  // media event followed by an unsupported domain event must not partially
  // replay the prefix of a batch whose full domain semantics are unavailable.
  // Resolve every ambiguous/unmatched mapping before the first domain write.
  // A missing resource is acceptable only when an immutable replay receipt
  // proves this exact event was already committed and its resource removed.
  const unresolvedMappings = mappings.filter(mapping => mapping.status !== 'matched');
  let firstUnresolvedWithoutReceipt = null;
  if (unresolvedMappings.length) {
    if (replayReceipts.length > unresolvedMappings.length) {
      throw new Error('privacy_recovery_replay_receipt_conflict');
    }
    const eventBySequence = new Map(events.map(event => [String(event.sequence), event]));
    const unresolvedBySequence = new Map(
      unresolvedMappings.map(mapping => [String(mapping.sequence), mapping])
    );
    const receiptBySequence = new Map();
    for (const receipt of replayReceipts) {
      const key = String(receipt.ledger_sequence);
      const mapping = unresolvedBySequence.get(key);
      if (!mapping || String(receipt.event_id) !== mapping.eventId || receiptBySequence.has(key)) {
        throw new Error('privacy_recovery_replay_receipt_conflict');
      }
      receiptBySequence.set(key, receipt);
    }
    for (const mapping of unresolvedMappings) {
      const event = eventBySequence.get(String(mapping.sequence));
      const receipt = receiptBySequence.get(String(mapping.sequence));
      if (!event) throw new Error('privacy_recovery_executor_sequence_range_incomplete');
      if (!receipt) {
        if (!firstUnresolvedWithoutReceipt ||
            Number(mapping.sequence) < Number(firstUnresolvedWithoutReceipt.sequence)) {
          firstUnresolvedWithoutReceipt = mapping;
        }
        continue;
      }
      if (String(receipt.event_id) !== mapping.eventId ||
          receipt.event_type !== mapping.eventType ||
          receipt.event_digest !== canonicalEventDigest(event)) {
        throw new Error('privacy_recovery_replay_receipt_conflict');
      }
    }
  }

  // Report the earliest blocking event in ledger order, regardless of whether
  // the blocker is an unsupported domain workflow or an unresolved mapping.
  const firstUnsupported = mappings.find(mapping => !SUPPORTED_PRIVACY_EVENTS.has(mapping.eventType));
  const blockers = [firstUnsupported, firstUnresolvedWithoutReceipt].filter(Boolean);
  blockers.sort((left, right) => Number(left.sequence) - Number(right.sequence));
  const firstBlocker = blockers[0];
  if (firstBlocker) {
    const unsupported = !SUPPORTED_PRIVACY_EVENTS.has(firstBlocker.eventType);
    return {
      complete: false,
      processedCount: 0,
      alreadyAppliedCount: 0,
      blockedSequence: Number(firstBlocker.sequence),
      blockedEventType: firstBlocker.eventType,
      blockedReason: unsupported
        ? (firstBlocker.eventType === 'account_erasure_requested'
          ? 'manual_reconciliation_required'
          : 'unsupported_domain_workflow')
        : 'mapping_' + firstBlocker.status,
      throughSequence
    };
  }

  let processedCount = 0;
  let alreadyAppliedCount = 0;
  for (const mapping of mappings) {
    const result = await applyEvent({
      pool,
      mapping,
      env,
      pseudonymKey: env.PRIVACY_RECOVERY_LEDGER_PSEUDONYM_KEY,
      photoStorageRoot,
      voiceStorageRoot
    });
    if (result.alreadyApplied) alreadyAppliedCount += 1;
    else processedCount += 1;
  }

  return {
    complete: true,
    processedCount,
    alreadyAppliedCount,
    blockedSequence: null,
    blockedEventType: null,
    throughSequence
  };
}

export async function runPrivateMediaPrivacyRecoveryFromEnvironment({
  env = process.env,
  pool: suppliedPool,
  snapshotLedgerSequence,
  throughSequence
} = {}) {
  assertIsolatedRestore(env);
  if (!env.DATABASE_URL) throw new Error('privacy_recovery_executor_database_url_required');
  const pool = suppliedPool || new Pool({
    connectionString: env.DATABASE_URL,
    max: 2,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
    ssl: env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined
  });
  try {
    return await runPrivateMediaPrivacyRecovery({
      pool,
      env,
      snapshotLedgerSequence,
      throughSequence,
      photoStorageRoot: env.PHOTO_STORAGE_DIR,
      voiceStorageRoot: env.VOICE_INTRO_STORAGE_DIR
    });
  } finally {
    if (!suppliedPool) await pool.end();
  }
}
