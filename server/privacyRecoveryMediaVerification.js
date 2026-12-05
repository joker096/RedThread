import { createHash } from 'node:crypto';
import { assertPrivacyRecoveryRestoreTarget, assertPrivacyRecoveryRestoreTargetConfig } from './privacyRecoveryTargetGuard.js';
import { verifyPhysicalPurgeAbsence } from './privacyRecoveryPhysicalPurgeVerification.js';
import { AD_CONSENT_VERSION } from './adConsentPreferences.js';

const OUTCOMES = Object.freeze({
  private_photo_erasure_requested: ['photo_erasure_queued', 'photos'],
  voice_intro_erasure_requested: ['voice_intro_erasure_queued', 'voice'],
  voice_intro_consent_withdrawn: ['voice_intro_consent_withdrawn', 'voice_consent'],
  identity_l3_consent_withdrawn: ['identity_l3_consent_withdrawn', 'identity_l3_consent'],
  gift_address_draft_consent_withdrawn: ['gift_address_draft_consent_withdrawn', 'gift_address_draft'],
  gift_order_consent_withdrawn: ['gift_order_consent_withdrawn', 'gift_order_consent'],
  ad_consent_revoked: ['ad_consent_revoked', 'ad_consent']
});

function eventDigest(row) {
  const canonical = [
    String(row.ledger_sequence), row.event_id, String(row.schema_version), row.event_type,
    String(row.subject_ref).toLowerCase(), row.resource_ref?.toLowerCase() ?? null,
    new Date(row.occurred_at).toISOString(), new Date(row.received_at).toISOString()
  ];
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function assertIsolated(env) {
  if (env.NODE_ENV === 'production' || env.PRIVACY_RECOVERY_RESTORE_ISOLATED !== 'true') {
    throw new Error('privacy_recovery_verification_requires_isolated_restore');
  }
}

function canonicalLedgerEvent(event) {
  return [
    String(event.sequence ?? event.ledger_sequence),
    String(event.event_id).toLowerCase(),
    String(event.schema_version),
    event.event_type,
    String(event.subject_ref).toLowerCase(),
    event.resource_ref?.toLowerCase() ?? null,
    new Date(event.occurred_at).toISOString(),
    new Date(event.received_at).toISOString()
  ];
}

export function assertPrivacyRecoveryArchiveEventsMatchStagedRows({
  snapshotLedgerSequence, throughSequence, archiveEvents, stagedRows
}) {
  if (!Number.isSafeInteger(snapshotLedgerSequence) || snapshotLedgerSequence < 0 ||
      !Number.isSafeInteger(throughSequence) || throughSequence < snapshotLedgerSequence ||
      !Array.isArray(archiveEvents) || archiveEvents.length !== throughSequence ||
      !Array.isArray(stagedRows)) {
    throw new Error('privacy_recovery_verification_archive_provenance_invalid');
  }
  const expected = archiveEvents.filter(event => event.sequence > snapshotLedgerSequence);
  if (expected.length !== throughSequence - snapshotLedgerSequence ||
      stagedRows.length !== expected.length) {
    throw new Error('privacy_recovery_verification_archive_range_mismatch');
  }
  for (let index = 0; index < expected.length; index += 1) {
    const archiveEvent = expected[index];
    const stagedRow = stagedRows[index];
    if (archiveEvent.sequence !== snapshotLedgerSequence + index + 1 ||
        Number(stagedRow.ledger_sequence) !== archiveEvent.sequence ||
        JSON.stringify(canonicalLedgerEvent(archiveEvent)) !==
          JSON.stringify(canonicalLedgerEvent(stagedRow))) {
      throw new Error('privacy_recovery_verification_archive_event_mismatch');
    }
  }
  return { verifiedArchiveEventCount: archiveEvents.length, verifiedStagedEventCount: stagedRows.length };
}

export async function verifyPrivateMediaPrivacyRecovery({
  pool,
  env = process.env,
  snapshotLedgerSequence,
  throughSequence,
  verifiedLedger,
  storageRoots,
  verifyPhysicalAbsence = verifyPhysicalPurgeAbsence
}) {
  assertIsolated(env);
  assertPrivacyRecoveryRestoreTargetConfig(env);
  if (!pool || typeof pool.connect !== 'function') throw new TypeError('privacy_recovery_verification_pool_required');
  if (verifiedLedger !== undefined) {
    if (!verifiedLedger || typeof verifiedLedger.snapshotId !== 'string' ||
        !/^[a-f0-9]{64}$/i.test(verifiedLedger.manifestSha256 || '') ||
        !/^[a-f0-9]{64}$/i.test(verifiedLedger.ledgerArchiveSha256 || '') ||
        !Number.isSafeInteger(verifiedLedger.snapshotLedgerSequence) ||
        !Number.isSafeInteger(verifiedLedger.throughSequence) ||
        !Number.isSafeInteger(verifiedLedger.eventCount) ||
        !Array.isArray(verifiedLedger.events)) {
      throw new TypeError('privacy_recovery_verification_verified_ledger_invalid');
    }
    snapshotLedgerSequence = verifiedLedger.snapshotLedgerSequence;
    throughSequence = verifiedLedger.throughSequence;
  }
  if (!Number.isSafeInteger(snapshotLedgerSequence) || snapshotLedgerSequence < 0 ||
      !Number.isSafeInteger(throughSequence) || throughSequence < snapshotLedgerSequence) {
    throw new TypeError('privacy_recovery_verification_watermark_invalid');
  }

  const client = await pool.connect();
  let transactionOpen = false;
  let beginAcknowledged = false;
  let commitAttempted = false;
  let releaseError = null;
  try {
    // BEGIN may reach PostgreSQL even when its acknowledgement is lost.
    transactionOpen = true;
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    beginAcknowledged = true;
    await assertPrivacyRecoveryRestoreTarget(client, env);
    if (verifiedLedger) {
      const importResult = await client.query(
        `SELECT manifest_sha256, ledger_archive_sha256, snapshot_ledger_sequence,
                through_sequence, event_count
           FROM privacy_recovery_restore_imports
          WHERE snapshot_id = $1`,
        [verifiedLedger.snapshotId]
      );
      const imported = importResult.rows?.[0];
      if (!imported ||
          String(imported.manifest_sha256).toLowerCase() !== verifiedLedger.manifestSha256.toLowerCase() ||
          String(imported.ledger_archive_sha256).toLowerCase() !== verifiedLedger.ledgerArchiveSha256.toLowerCase() ||
          Number(imported.snapshot_ledger_sequence) !== snapshotLedgerSequence ||
          Number(imported.through_sequence) !== throughSequence ||
          Number(imported.event_count) !== verifiedLedger.eventCount) {
        throw new Error('privacy_recovery_verification_import_provenance_missing_or_mismatched');
      }
    }
    const result = await client.query(
      `SELECT e.ledger_sequence, e.event_id, e.schema_version, e.event_type,
              e.subject_ref, e.resource_ref, e.occurred_at, e.received_at,
              r.event_digest, r.event_type AS receipt_event_type,
              r.outcome_code, x.event_type AS effect_event_type, x.subject_user_id, x.resource_id, x.purge_count
         FROM privacy_recovery_events e
         LEFT JOIN privacy_recovery_replay_receipts r
           ON r.ledger_sequence = e.ledger_sequence AND r.event_id = e.event_id
         LEFT JOIN privacy_recovery_replay_effects x
           ON x.ledger_sequence = e.ledger_sequence AND x.event_id = e.event_id
        WHERE e.ledger_sequence > $1 AND e.ledger_sequence <= $2
        ORDER BY e.ledger_sequence ASC`,
      [snapshotLedgerSequence, throughSequence]
    );
    const events = result.rows || [];
    if (events.length !== throughSequence - snapshotLedgerSequence) {
      throw new Error('privacy_recovery_verification_sequence_range_incomplete');
    }
    if (verifiedLedger) {
      if (verifiedLedger.eventCount !== throughSequence ||
          verifiedLedger.events.length !== verifiedLedger.eventCount) {
        throw new Error('privacy_recovery_verification_verified_ledger_range_invalid');
      }
      assertPrivacyRecoveryArchiveEventsMatchStagedRows({
        snapshotLedgerSequence, throughSequence,
        archiveEvents: verifiedLedger.events, stagedRows: events
      });
      const beyondArchive = await client.query(
        'SELECT ledger_sequence FROM privacy_recovery_events WHERE ledger_sequence > $1 LIMIT 1',
        [throughSequence]
      );
      if ((beyondArchive.rows || []).length) {
        throw new Error('privacy_recovery_verification_events_beyond_authenticated_archive');
      }
    }

    const effects = [];
    for (let i = 0; i < events.length; i += 1) {
      const row = events[i];
      if (Number(row.ledger_sequence) !== snapshotLedgerSequence + i + 1) {
        throw new Error('privacy_recovery_verification_sequence_gap');
      }
      const expected = OUTCOMES[row.event_type];
      if (!expected) throw new Error('privacy_recovery_verification_unsupported_event');
      if (!row.event_digest || row.event_type !== row.receipt_event_type || row.event_type !== row.effect_event_type ||
          row.outcome_code !== expected[0] || row.event_digest !== eventDigest(row)) {
        throw new Error('privacy_recovery_verification_receipt_mismatch');
      }
      const zeroPurge = ['gift_address_draft', 'gift_order_consent', 'ad_consent'].includes(expected[1]);
      const multiPurge = ['voice_consent', 'identity_l3_consent'].includes(expected[1]);
      const subjectOnlyEvent = ['voice_consent', 'identity_l3_consent', 'ad_consent'].includes(expected[1]);
      const resourceMissing = subjectOnlyEvent
        ? row.resource_id !== null || row.resource_ref !== null
        : !row.resource_id || row.resource_ref == null;
      const purgeCount = Number(row.purge_count);
      if (!row.subject_user_id || resourceMissing ||
          !Number.isSafeInteger(purgeCount) || purgeCount < 0 ||
          (zeroPurge && purgeCount !== 0) ||
          (!zeroPurge && !multiPurge && purgeCount !== 1)) {
        throw new Error('privacy_recovery_verification_effect_missing');
      }
      effects.push(row);
    }

    const photoIds = effects.filter(row => row.event_type === 'private_photo_erasure_requested').map(row => row.resource_id);
    const voiceIds = effects.filter(row => row.event_type === 'voice_intro_erasure_requested').map(row => row.resource_id);
    if (photoIds.length) {
      const remaining = await client.query('SELECT id FROM photo_assets WHERE id = ANY($1::uuid[])', [photoIds]);
      if ((remaining.rows || []).length) throw new Error('privacy_recovery_verification_photo_metadata_remains');
      const urls = await client.query(
        'SELECT user_id, photo_urls FROM profiles WHERE user_id = ANY($1::uuid[])',
        [[...new Set(effects.filter(row => row.event_type === 'private_photo_erasure_requested').map(row => row.subject_user_id))]]
      );
      const removedUrls = new Set(photoIds.map(id => '/api/photos/' + id));
      for (const profile of urls.rows || []) {
        if ((profile.photo_urls || []).some(url => removedUrls.has(url))) {
          throw new Error('privacy_recovery_verification_photo_visibility_remains');
        }
      }
    }
    if (voiceIds.length) {
      const remaining = await client.query('SELECT id FROM profile_voice_intros WHERE id = ANY($1::uuid[])', [voiceIds]);
      if ((remaining.rows || []).length) throw new Error('privacy_recovery_verification_voice_metadata_remains');
    }

    const consentEffects = effects.filter(row => row.event_type === 'voice_intro_consent_withdrawn');
    for (const effect of consentEffects) {
      const consent = await client.query(
        'SELECT consent_version, withdrawn_at FROM profile_voice_intro_consents WHERE user_id = $1',
        [effect.subject_user_id]
      );
      if (consent.rowCount !== 1 || Number(consent.rows[0].consent_version) !== 1 ||
          !consent.rows[0].withdrawn_at) {
        throw new Error('privacy_recovery_verification_voice_consent_active');
      }
      const intros = await client.query(
        'SELECT id FROM profile_voice_intros WHERE user_id = $1',
        [effect.subject_user_id]
      );
      if ((intros.rows || []).length) throw new Error('privacy_recovery_verification_voice_intros_remain');
    }

    const l3Effects = effects.filter(row => row.event_type === 'identity_l3_consent_withdrawn');
    for (const effect of l3Effects) {
      const consent = await client.query(
        'SELECT consent_version, withdrawn_at FROM identity_l3_consents WHERE user_id = $1',
        [effect.subject_user_id]
      );
      if (consent.rowCount !== 1 || Number(consent.rows[0].consent_version) !== 2 ||
          !consent.rows[0].withdrawn_at) {
        throw new Error('privacy_recovery_verification_identity_l3_consent_active');
      }
      const tokens = await client.query(
        `SELECT id FROM identity_l3_upload_tokens
          WHERE user_id = $1 AND consumed_at IS NULL AND revoked_at IS NULL
             AND expires_at > statement_timestamp()`,
        [effect.subject_user_id]
      );
      if ((tokens.rows || []).length) {
        throw new Error('privacy_recovery_verification_identity_l3_upload_token_active');
      }
      const submissions = await client.query(
        `SELECT id FROM identity_l3_submissions
          WHERE user_id = $1
            AND (
              status IN ('draft', 'upload_authorized', 'uploaded', 'processing', 'pending_review', 'approved')
              OR storage_object_key IS NOT NULL
            )`,
        [effect.subject_user_id]
      );
      if ((submissions.rows || []).length) {
        throw new Error('privacy_recovery_verification_identity_l3_media_remains');
      }
      const jobs = await client.query(
        `SELECT id FROM identity_l3_media_purge_jobs
          WHERE user_id = $1 AND status <> 'completed'`,
        [effect.subject_user_id]
      );
      if ((jobs.rows || []).length) {
        throw new Error('privacy_recovery_verification_identity_l3_purge_incomplete');
      }
    }

    const giftDraftEffects = effects.filter(row => row.event_type === 'gift_address_draft_consent_withdrawn');
    for (const effect of giftDraftEffects) {
      const order = await client.query(
        'SELECT recipient_id FROM gift_delivery_orders WHERE id = $1',
        [effect.resource_id]
      );
      if (order.rowCount !== 1 || order.rows[0].recipient_id !== effect.subject_user_id) {
        throw new Error('privacy_recovery_verification_gift_address_draft_owner_mismatch');
      }
      const consent = await client.query(
        `SELECT action FROM gift_address_draft_consent_events
          WHERE order_id = $1 AND recipient_user_id = $2
          ORDER BY id DESC LIMIT 1`,
        [effect.resource_id, effect.subject_user_id]
      );
      if (consent.rowCount !== 1 || consent.rows[0].action !== 'withdrawn') {
        throw new Error('privacy_recovery_verification_gift_address_draft_consent_active');
      }
      const draft = await client.query(
        'SELECT order_id FROM gift_address_drafts WHERE order_id = $1 AND recipient_user_id = $2',
        [effect.resource_id, effect.subject_user_id]
      );
      if (draft.rowCount !== 0) {
        throw new Error('privacy_recovery_verification_gift_address_draft_remains');
      }
    }

    const giftOrderConsentEffects = effects.filter(row => row.event_type === 'gift_order_consent_withdrawn');
    for (const effect of giftOrderConsentEffects) {
      const order = await client.query(
        `SELECT recipient_id, status, consent_withdrawn_at,
                address_vault_ref, address_verified_at, payment_status
           FROM gift_delivery_orders
          WHERE id = $1`,
        [effect.resource_id]
      );
      const row = order.rows[0];
      const sourceEvent = events.find(event =>
        event.event_type === 'gift_order_consent_withdrawn' &&
        String(event.ledger_sequence) === String(effect.ledger_sequence)
      );
      if (!row || !sourceEvent || row.recipient_id !== effect.subject_user_id ||
          row.status !== 'cancelled' || !row.consent_withdrawn_at ||
          new Date(row.consent_withdrawn_at).getTime() !== new Date(sourceEvent.occurred_at).getTime() ||
          row.address_vault_ref != null || row.address_verified_at != null ||
          !['not_started', 'failed', 'voided'].includes(row.payment_status)) {
        throw new Error('privacy_recovery_verification_gift_order_consent_state_invalid');
      }
      const vault = await client.query(
        'SELECT order_id FROM gift_address_vault_entries WHERE order_id = $1 AND recipient_user_id = $2',
        [effect.resource_id, effect.subject_user_id]
      );
      if ((vault.rows || []).length) {
        throw new Error('privacy_recovery_verification_gift_order_address_vault_remains');
      }
      const draftConsent = await client.query(
        `SELECT action FROM gift_address_draft_consent_events
          WHERE order_id = $1 AND recipient_user_id = $2
          ORDER BY id DESC LIMIT 1`,
        [effect.resource_id, effect.subject_user_id]
      );
      if (draftConsent.rowCount > 1 ||
          (draftConsent.rowCount === 1 && draftConsent.rows[0].action !== 'withdrawn')) {
        throw new Error('privacy_recovery_verification_gift_order_address_draft_consent_active');
      }
      const draft = await client.query(
        'SELECT order_id FROM gift_address_drafts WHERE order_id = $1 AND recipient_user_id = $2',
        [effect.resource_id, effect.subject_user_id]
      );
      if (draft.rowCount !== 0) {
        throw new Error('privacy_recovery_verification_gift_order_address_draft_remains');
      }
      const audit = await client.query(
        `SELECT event_type, from_status, to_status
           FROM gift_delivery_order_events
          WHERE order_id = $1 AND event_type = 'consent_withdrawn'
          ORDER BY id DESC LIMIT 1`,
        [effect.resource_id]
      );
      if (audit.rowCount !== 1 || audit.rows[0].to_status !== 'cancelled' ||
          !['recipient_accepted', 'address_verified'].includes(audit.rows[0].from_status)) {
        throw new Error('privacy_recovery_verification_gift_order_withdrawal_audit_missing');
      }
    }

    const adConsentEffects = effects.filter(row => row.event_type === 'ad_consent_revoked');
    for (const effect of adConsentEffects) {
      const preferences = await client.query(
        `SELECT ads_consent, date_offers_consent, wedding_offers_consent,
                marriage_planning_opt_in, category_consents, consent_version
           FROM ad_consent_preferences
          WHERE user_id = $1`,
        [effect.subject_user_id]
      );
      const row = preferences.rows[0];
      if (!row || row.ads_consent !== false || row.date_offers_consent !== false ||
          row.wedding_offers_consent !== false || row.marriage_planning_opt_in !== false ||
          Number(row.consent_version) !== AD_CONSENT_VERSION ||
          !row.category_consents || typeof row.category_consents !== 'object' ||
          Array.isArray(row.category_consents) || Object.keys(row.category_consents).length !== 0) {
        throw new Error('privacy_recovery_verification_ad_consent_not_revoked');
      }
      const history = await client.query(
        `SELECT preferences, consent_version
           FROM ad_consent_history
          WHERE user_id = $1
          ORDER BY id DESC LIMIT 1`,
        [effect.subject_user_id]
      );
      const snapshot = history.rows[0]?.preferences;
      if (history.rowCount !== 1 || Number(history.rows[0].consent_version) !== AD_CONSENT_VERSION ||
          !snapshot || snapshot.adsConsent !== false ||
          snapshot.dateOffersConsent !== false || snapshot.weddingOffersConsent !== false ||
          snapshot.marriagePlanningOptIn !== false ||
          !snapshot.categoryConsents || Object.keys(snapshot.categoryConsents).length !== 0) {
        throw new Error('privacy_recovery_verification_ad_consent_history_missing');
      }
    }

    const expiredGiftDrafts = await client.query(
      `SELECT order_id FROM gift_address_drafts
        WHERE expires_at <= statement_timestamp()
        LIMIT 1`
    );
    if ((expiredGiftDrafts.rows || []).length) {
      throw new Error('privacy_recovery_verification_expired_gift_address_draft_remains');
    }

    const obligationsResult = await client.query(
      `SELECT ledger_sequence, queue_name, storage_path_sha256
         FROM privacy_recovery_replay_purge_obligations
        WHERE ledger_sequence > $1 AND ledger_sequence <= $2`,
      [snapshotLedgerSequence, throughSequence]
    );
    const obligationRows = obligationsResult.rows || [];
    for (const row of effects) {
      const expectedQueue = row.event_type === 'private_photo_erasure_requested'
        ? 'private_photo'
        : row.event_type === 'identity_l3_consent_withdrawn'
          ? 'identity_l3_media' : 'private_voice_intro';
      const eventObligations = obligationRows.filter(item =>
        String(item.ledger_sequence) === String(row.ledger_sequence)
      );
      if (eventObligations.length !== Number(row.purge_count) ||
          eventObligations.some(item => item.queue_name !== expectedQueue)) {
        throw new Error('privacy_recovery_verification_purge_obligation_missing');
      }
    }
    const completionResult = await client.query(
      `SELECT ledger_sequence, queue_name, storage_path_sha256
         FROM privacy_recovery_replay_purge_completions
        WHERE ledger_sequence > $1 AND ledger_sequence <= $2`,
      [snapshotLedgerSequence, throughSequence]
    );
    const completionRows = completionResult.rows || [];
    if (completionRows.length !== obligationRows.length) {
      throw new Error('privacy_recovery_verification_purge_completion_missing');
    }
    if (typeof verifyPhysicalAbsence !== 'function') {
      throw new TypeError('privacy_recovery_verification_physical_adapter_invalid');
    }
    const danglingProfilePhotoUrl = await client.query(
      `SELECT p.user_id, urls.photo_url
         FROM profiles p
         CROSS JOIN LATERAL unnest(COALESCE(p.photo_urls, ARRAY[]::text[])) AS urls(photo_url)
         LEFT JOIN photo_assets asset
           ON asset.user_id = p.user_id
          AND lower(urls.photo_url) = lower('/api/photos/' || asset.id::text)
        WHERE asset.id IS NULL
        LIMIT 1`
    );
    if ((danglingProfilePhotoUrl.rows || []).length) {
      throw new Error('privacy_recovery_verification_profile_photo_reference_missing');
    }
    const withdrawnVoiceMedia = await client.query(
      `SELECT intro.id
         FROM profile_voice_intros intro
         LEFT JOIN profile_voice_intro_consents consent ON consent.user_id = intro.user_id
        WHERE consent.user_id IS NULL OR consent.withdrawn_at IS NOT NULL
           OR COALESCE(consent.consent_version, 0) <> 1
        LIMIT 1`
    );
    if ((withdrawnVoiceMedia.rows || []).length) {
      throw new Error('privacy_recovery_verification_voice_media_without_active_consent');
    }
    const withdrawnL3Media = await client.query(
      `SELECT submission.id
         FROM identity_l3_submissions submission
         LEFT JOIN identity_l3_consents consent ON consent.user_id = submission.user_id
        WHERE (
          submission.status IN ('draft', 'upload_authorized', 'uploaded', 'processing', 'pending_review', 'approved')
          OR submission.storage_object_key IS NOT NULL
        )
          AND (consent.user_id IS NULL OR consent.withdrawn_at IS NOT NULL
               OR COALESCE(consent.consent_version, 0) <> 2)
        LIMIT 1`
    );
    if ((withdrawnL3Media.rows || []).length) {
      throw new Error('privacy_recovery_verification_l3_media_without_active_consent');
    }
    const withdrawnL3Tokens = await client.query(
      `SELECT token.id
         FROM identity_l3_upload_tokens token
         LEFT JOIN identity_l3_consents consent ON consent.user_id = token.user_id
        WHERE token.consumed_at IS NULL
          AND token.revoked_at IS NULL
          AND token.expires_at > statement_timestamp()
          AND (consent.user_id IS NULL OR consent.withdrawn_at IS NOT NULL
               OR consent.consent_version <> 2)
        LIMIT 1`
    );
    if ((withdrawnL3Tokens.rows || []).length) {
      throw new Error('privacy_recovery_verification_l3_upload_token_without_active_consent');
    }
    const photoAssets = await client.query('SELECT storage_path FROM photo_assets');
    const voiceIntros = await client.query('SELECT storage_path FROM profile_voice_intros');
    const photoQueue = await client.query('SELECT storage_path FROM private_photo_purge_queue');
    const voiceQueue = await client.query('SELECT storage_path FROM private_voice_intro_purge_queue');
    const l3Objects = await client.query('SELECT storage_object_key FROM identity_l3_submissions WHERE storage_object_key IS NOT NULL');
    const l3QueuedObjects = await client.query(
      `SELECT submission.storage_object_key
         FROM identity_l3_media_purge_jobs job
         JOIN identity_l3_submissions submission
           ON submission.id = job.submission_id AND submission.user_id = job.user_id
        WHERE job.status <> 'completed' AND submission.storage_object_key IS NOT NULL`
    );
    const l3PendingJobs = await client.query(
      "SELECT id FROM identity_l3_media_purge_jobs WHERE status <> 'completed'"
    );
    await verifyPhysicalAbsence({
      obligations: obligationRows,
      storageRoots,
      liveObjectLocators: {
        private_photo: (photoAssets.rows || []).map(row => row.storage_path),
        private_voice_intro: (voiceIntros.rows || []).map(row => row.storage_path),
        identity_l3_media: (l3Objects.rows || []).map(row => row.storage_object_key)
      },
      queuedObjectLocators: {
        private_photo: (photoQueue.rows || []).map(row => row.storage_path),
        private_voice_intro: (voiceQueue.rows || []).map(row => row.storage_path),
        identity_l3_media: (l3QueuedObjects.rows || []).map(row => row.storage_object_key)
      }
    });
    const queueDigests = {
      private_photo: new Set((photoQueue.rows || []).map(row => sha256(row.storage_path))),
      private_voice_intro: new Set((voiceQueue.rows || []).map(row => sha256(row.storage_path))),
      identity_l3_media: new Set((l3Objects.rows || []).map(row => sha256(row.storage_object_key)))
    };
    for (const obligation of obligationRows) {
      const completionCount = completionRows.filter(item =>
        String(item.ledger_sequence) === String(obligation.ledger_sequence) &&
        item.queue_name === obligation.queue_name &&
        item.storage_path_sha256 === obligation.storage_path_sha256
      ).length;
      if (completionCount !== 1) {
        throw new Error('privacy_recovery_verification_purge_completion_missing');
      }
      if (queueDigests[obligation.queue_name]?.has(obligation.storage_path_sha256)) {
        throw new Error('privacy_recovery_verification_purge_still_queued');
      }
    }
    if ((photoQueue.rows || []).length || (voiceQueue.rows || []).length ||
        (l3PendingJobs.rows || []).length) {
      throw new Error('privacy_recovery_verification_purge_queue_not_empty');
    }

    // The restored DB may contain transactional Ledger work captured before
    // the external export watermark. Do not declare recovery complete until
    // automatic intents are staged, every outbox event is acknowledged, and
    // every ACK-gated domain operation has reached its applied state.
    const pendingIntents = await client.query(
      'SELECT event_id FROM privacy_recovery_ledger_intents LIMIT 1'
    );
    if ((pendingIntents.rows || []).length) {
      throw new Error('privacy_recovery_verification_ledger_intents_pending');
    }
    const undeliveredOutbox = await client.query(
      "SELECT event_id FROM privacy_recovery_ledger_outbox WHERE status <> 'acknowledged' LIMIT 1"
    );
    if ((undeliveredOutbox.rows || []).length) {
      throw new Error('privacy_recovery_verification_ledger_outbox_pending');
    }
    const unappliedOperations = await client.query(
      "SELECT operation_id FROM privacy_recovery_operations WHERE status <> 'applied' LIMIT 1"
    );
    if ((unappliedOperations.rows || []).length) {
      throw new Error('privacy_recovery_verification_ack_gated_operations_pending');
    }

    commitAttempted = true;
    await client.query('COMMIT');
    transactionOpen = false;
    return {
      complete: true,
      ...(verifiedLedger ? {
        archiveProvenance: {
          snapshotId: verifiedLedger.snapshotId,
          manifestSha256: verifiedLedger.manifestSha256,
          ledgerArchiveSha256: verifiedLedger.ledgerArchiveSha256,
          snapshotLedgerSequence,
          throughSequence,
          eventCount: verifiedLedger.eventCount
        }
      } : {}),
      verifiedEventCount: events.length,
      verifiedPhotoErasureCount: photoIds.length,
      verifiedVoiceErasureCount: voiceIds.length,
      verifiedVoiceConsentWithdrawalCount: consentEffects.length,
      verifiedGiftAddressDraftWithdrawalCount: giftDraftEffects.length,
      verifiedGiftOrderConsentWithdrawalCount: giftOrderConsentEffects.length,
      verifiedAdConsentRevocationCount: adConsentEffects.length,
      verifiedPurgeObligationCount: obligationRows.length,
      verifiedPurgeCompletionCount: completionRows.length,
      verifiedPendingLedgerIntentCount: 0,
      verifiedUndeliveredOutboxCount: 0,
      verifiedUnappliedOperationCount: 0,
      throughSequence
    };
  } catch (error) {
    if (!beginAcknowledged || commitAttempted) {
      // A lost BEGIN/COMMIT acknowledgement leaves the transaction outcome
      // uncertain. Do not issue another command on this connection.
      releaseError = error;
    } else if (transactionOpen) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        // Never return a connection with unknown transaction state to the pool.
        releaseError = rollbackError;
      }
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}
