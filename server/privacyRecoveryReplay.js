import { assertPrivacyRecoveryReplayTarget } from './privacyRecoveryTargetGuard.js';

const EVENT_TYPES = new Set([
  'account_erasure_requested',
  'voice_intro_consent_withdrawn',
  'voice_intro_erasure_requested',
  'private_photo_erasure_requested',
  'identity_l3_consent_withdrawn',
  'ad_consent_revoked',
  'gift_order_consent_withdrawn',
  'gift_address_draft_consent_withdrawn'
]);

function validEvent(event, expectedSequence) {
  return Boolean(event && typeof event === 'object' && !Array.isArray(event) &&
    event.sequence === expectedSequence &&
    typeof event.event_id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(event.event_id) &&
    event.schema_version === 1 && EVENT_TYPES.has(event.event_type) &&
    typeof event.subject_ref === 'string' && /^[a-f0-9]{64}$/i.test(event.subject_ref) &&
    (event.resource_ref === null || event.resource_ref === undefined ||
      (typeof event.resource_ref === 'string' && /^[a-f0-9]{64}$/i.test(event.resource_ref))) &&
    (!['gift_order_consent_withdrawn', 'gift_address_draft_consent_withdrawn'].includes(event.event_type) || typeof event.resource_ref === 'string') &&
    typeof event.occurred_at === 'string' && Number.isFinite(Date.parse(event.occurred_at)) &&
    typeof event.received_at === 'string' && Number.isFinite(Date.parse(event.received_at)));
}

function canonicalEvent(event) {
  return [
    String(event.sequence), event.event_id, String(event.schema_version), event.event_type,
    event.subject_ref.toLowerCase(), event.resource_ref?.toLowerCase() ?? null,
    new Date(event.occurred_at).toISOString(), new Date(event.received_at).toISOString()
  ];
}

export async function stagePrivacyRecoveryEvents(client, {
  snapshotLedgerSequence,
  events,
  env = process.env,
  verifiedLedger
}) {
  if (!client || typeof client.query !== 'function' ||
      !Number.isSafeInteger(snapshotLedgerSequence) || snapshotLedgerSequence < 0 ||
      !Array.isArray(events)) {
    throw new TypeError('privacy_recovery_stage_input_invalid');
  }
  const seenIds = new Set();
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (!validEvent(event, index + 1) || seenIds.has(event.event_id)) {
      throw new Error('privacy_recovery_stage_archive_invalid');
    }
    seenIds.add(event.event_id);
  }
  const watermark = events.length;
  if (snapshotLedgerSequence > watermark) {
    throw new Error('privacy_recovery_snapshot_watermark_ahead_of_archive');
  }
  if (verifiedLedger !== undefined) {
    if (!verifiedLedger || !/^[A-Za-z0-9_-]{1,64}$/.test(verifiedLedger.snapshotId || '') ||
        !/^[a-f0-9]{64}$/i.test(verifiedLedger.manifestSha256 || '') ||
        !/^[a-f0-9]{64}$/i.test(verifiedLedger.ledgerArchiveSha256 || '') ||
        verifiedLedger.snapshotLedgerSequence !== snapshotLedgerSequence ||
        verifiedLedger.throughSequence !== watermark ||
        verifiedLedger.eventCount !== watermark ||
        !Array.isArray(verifiedLedger.events) || verifiedLedger.events.length !== events.length ||
        verifiedLedger.events.some((event, index) =>
          JSON.stringify(canonicalEvent(event)) !== JSON.stringify(canonicalEvent(events[index])))) {
      throw new Error('privacy_recovery_stage_verified_bundle_metadata_invalid');
    }
  }
  // Verify the actual PostgreSQL session identity on the same client that will
  // perform staging. Recovery staging is never permitted against an implicit target.
  await assertPrivacyRecoveryReplayTarget(client, env);
  const pending = events.filter(event => event.sequence > snapshotLedgerSequence);
  if (pending.length === 0 && verifiedLedger === undefined) {
    return { snapshotLedgerSequence, stagedCount: 0, alreadyPresentCount: 0, throughSequence: watermark };
  }

  let transactionOpen = true; // BEGIN may have reached PostgreSQL even if its acknowledgement is lost.
  let commitAttempted = false;
  let insertedCount = 0;
  let alreadyPresentCount = 0;
  try {
    try { await client.query('BEGIN'); }
    catch (error) { error.discardClient = true; throw error; }
    for (const event of pending) {
      const values = [
        event.sequence, event.event_id, event.schema_version, event.event_type,
        event.subject_ref.toLowerCase(), event.resource_ref?.toLowerCase() ?? null,
        event.occurred_at, event.received_at
      ];
      // Serialize idempotent staging by immutable identity. The ledger table
      // is append-only, so SELECT FOR SHARE would incorrectly require UPDATE.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('privacy-recovery-stage-event:' || $1::uuid::text))",
        [event.event_id]
      );
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('privacy-recovery-stage-sequence:' || $1::text))",
        [event.sequence]
      );
      const inserted = await client.query(
        `INSERT INTO privacy_recovery_events
          (ledger_sequence, event_id, schema_version, event_type, subject_ref, resource_ref, occurred_at, received_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT DO NOTHING
         RETURNING ledger_sequence`,
        values
      );
      if (inserted.rowCount === 1) {
        insertedCount += 1;
        continue;
      }

      const existing = await client.query(
        `SELECT ledger_sequence, event_id, schema_version, event_type, subject_ref,
                resource_ref, occurred_at, received_at
           FROM privacy_recovery_events
          WHERE ledger_sequence = $1 OR event_id = $2
`,
        [event.sequence, event.event_id]
      );
      if (existing.rowCount !== 1) throw new Error('privacy_recovery_stage_conflict_unresolved');
      const row = existing.rows[0];
      const actual = [
        String(row.ledger_sequence), row.event_id, String(row.schema_version), row.event_type,
        String(row.subject_ref).toLowerCase(), row.resource_ref?.toLowerCase() ?? null,
        new Date(row.occurred_at).toISOString(), new Date(row.received_at).toISOString()
      ];
      const expected = canonicalEvent(event);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error('privacy_recovery_stage_conflicting_existing_event');
      }
      alreadyPresentCount += 1;
    }
    if (verifiedLedger) {
      const importValues = [
        verifiedLedger.snapshotId,
        verifiedLedger.manifestSha256.toLowerCase(),
        verifiedLedger.ledgerArchiveSha256.toLowerCase(),
        snapshotLedgerSequence,
        watermark,
        verifiedLedger.eventCount
      ];
      const recorded = await client.query(
        `INSERT INTO privacy_recovery_restore_imports
          (snapshot_id, manifest_sha256, ledger_archive_sha256,
           snapshot_ledger_sequence, through_sequence, event_count)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (snapshot_id) DO NOTHING
         RETURNING snapshot_id`,
        importValues
      );
      if (recorded.rowCount !== 1) {
        const existingImport = await client.query(
          `SELECT manifest_sha256, ledger_archive_sha256, snapshot_ledger_sequence,
                  through_sequence, event_count
             FROM privacy_recovery_restore_imports
            WHERE snapshot_id = $1`,
          [verifiedLedger.snapshotId]
        );
        const row = existingImport.rows?.[0];
        const actual = row && [
          String(row.manifest_sha256).toLowerCase(),
          String(row.ledger_archive_sha256).toLowerCase(),
          String(row.snapshot_ledger_sequence),
          String(row.through_sequence),
          String(row.event_count)
        ];
        const expected = [
          verifiedLedger.manifestSha256.toLowerCase(),
          verifiedLedger.ledgerArchiveSha256.toLowerCase(),
          String(snapshotLedgerSequence),
          String(watermark),
          String(verifiedLedger.eventCount)
        ];
        if (!actual || JSON.stringify(actual) !== JSON.stringify(expected)) {
          throw new Error('privacy_recovery_stage_conflicting_bundle_snapshot');
        }
      }
    }
    commitAttempted = true;
    await client.query('COMMIT');
    transactionOpen = false;
    commitAttempted = false;
  } catch (error) {
    if (commitAttempted) error.discardClient = true;
    // Once COMMIT has been sent its outcome is unknown. Never issue ROLLBACK:
    // it cannot establish whether the transaction committed, and the caller
    // must destroy this connection rather than reuse an uncertain session.
    if (transactionOpen && !commitAttempted && !error.discardClient) {
      try { await client.query('ROLLBACK'); }
      catch (rollbackError) { error.rollbackError = rollbackError; error.discardClient = true; }
    }
    throw error;
  }
  return {
    snapshotLedgerSequence,
    stagedCount: insertedCount,
    alreadyPresentCount,
    throughSequence: watermark,
    ...(verifiedLedger !== undefined ? { restoreImportRecorded: true } : {})
  };
}
