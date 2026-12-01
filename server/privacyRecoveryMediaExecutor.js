import { createHash, createHmac } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { acquireGiftSafetyPairLock, acquireGiftSafetyUserLocks } from './giftOrderCreationService.js';
import { withdrawGiftAddressDraft } from './giftAddressDraftService.js';
import { revokeGiftAddressVaultEntry } from './giftAddressVault.js';
import { AD_CONSENT_VERSION } from './adConsentPreferences.js';
import { GIFT_ADDRESS_DRAFT_CONSENT_VERSION } from './giftAddressDraft.js';
import { assertPrivacyRecoveryReplayTarget, assertPrivacyRecoveryRestoreTargetConfig } from './privacyRecoveryTargetGuard.js';
import { resolvePrivatePhotoPath, queuePrivatePhotoPurges } from './photoPurge.js';
import {
  ensurePrivateVoiceIntroStorageRoot,
  resolvePrivateVoiceIntroPath,
  queuePrivateVoiceIntroPurges
} from './voiceIntroStorage.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EVENT_OUTCOMES = Object.freeze({
  private_photo_erasure_requested: ['photo_erasure_queued', 'photos'],
  voice_intro_erasure_requested: ['voice_intro_erasure_queued', 'voice'],
  voice_intro_consent_withdrawn: ['voice_intro_consent_withdrawn', 'voice_consent'],
  identity_l3_consent_withdrawn: ['identity_l3_consent_withdrawn', 'identity_l3_consent'],
  gift_address_draft_consent_withdrawn: ['gift_address_draft_consent_withdrawn', 'gift_address_draft'],
  gift_order_consent_withdrawn: ['gift_order_consent_withdrawn', 'gift_order_consent'],
  ad_consent_revoked: ['ad_consent_revoked', 'ad_consent']
});

function canonicalEvent(row) {
  return [
    String(row.ledger_sequence), row.event_id, String(row.schema_version), row.event_type,
    String(row.subject_ref).toLowerCase(), row.resource_ref?.toLowerCase() ?? null,
    new Date(row.occurred_at).toISOString(), new Date(row.received_at).toISOString()
  ];
}

function digestEvent(row) {
  return createHash('sha256').update(JSON.stringify(canonicalEvent(row))).digest('hex');
}

function assertUuid(value, code) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new Error(code);
}

function assertMapping(row, mapping, pseudonymKey) {
  if (!mapping || mapping.status !== 'matched' || typeof pseudonymKey !== 'string' || pseudonymKey.length < 32) {
    throw new Error('privacy_recovery_mapping_unresolved');
  }
  assertUuid(mapping.subjectUserId, 'privacy_recovery_subject_mapping_invalid');
  const subjectRef = createHmac('sha256', pseudonymKey).update(mapping.subjectUserId, 'utf8').digest('hex');
  if (subjectRef !== String(row.subject_ref).toLowerCase()) throw new Error('privacy_recovery_subject_mapping_mismatch');
  const subjectOnlyEvent = [
    'voice_intro_consent_withdrawn',
    'identity_l3_consent_withdrawn',
    'ad_consent_revoked'
  ].includes(row.event_type);
  if (subjectOnlyEvent) {
    if (row.resource_ref != null || mapping.resourceId != null) {
      throw new Error('privacy_recovery_unexpected_resource_mapping');
    }
  } else {
    assertUuid(mapping.resourceId, 'privacy_recovery_resource_mapping_invalid');
    if (typeof row.resource_ref !== 'string') {
      throw new Error('privacy_recovery_resource_reference_missing');
    }
    const resourceRef = createHmac('sha256', pseudonymKey).update(mapping.resourceId, 'utf8').digest('hex');
    if (resourceRef !== row.resource_ref.toLowerCase()) throw new Error('privacy_recovery_resource_mapping_mismatch');
  }
}

async function assertPhotoRoot(storageRoot) {
  if (typeof storageRoot !== 'string' || storageRoot.trim() === '') throw new Error('privacy_recovery_photo_root_required');
  const root = path.resolve(storageRoot);
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(root) !== root) {
    throw new Error('privacy_recovery_photo_root_not_private_directory');
  }
  return root;
}

async function readStagedEvent(client, mapping) {
  const result = await client.query(
    `SELECT ledger_sequence, event_id, schema_version, event_type, subject_ref,
            resource_ref, occurred_at, received_at
       FROM privacy_recovery_events
      WHERE ledger_sequence = $1 AND event_id = $2
`,
    [mapping.sequence, mapping.eventId]
  );
  if (result.rowCount !== 1) throw new Error('privacy_recovery_staged_event_missing');
  return result.rows[0];
}

/**
 * Apply one mapped photo/voice event to an isolated restored database.
 * The database receipt and domain mutations commit atomically. This function
 * only queues encrypted/private files; it never unlinks files or starts workers.
 */
export async function applyPrivateMediaPrivacyRecoveryEvent({
  pool,
  mapping,
  pseudonymKey,
  photoStorageRoot,
  voiceStorageRoot,
  env = process.env
}) {
  if (!pool || typeof pool.connect !== 'function' || !mapping ||
      !Object.hasOwn(EVENT_OUTCOMES, mapping.eventType)) {
    throw new TypeError('privacy_recovery_media_executor_input_invalid');
  }

  assertPrivacyRecoveryRestoreTargetConfig(env);
  const client = await pool.connect();
  let transactionOpen = false;
  let commitAttempted = false;
  let releaseError;
  let replayEffectResourceId = null;
  let purgeQueueName = null;
  let purgeStoragePaths = [];
  try {
    transactionOpen = true; // BEGIN may have reached PostgreSQL even if its acknowledgement is lost.
    try { await client.query('BEGIN'); }
    catch (error) { releaseError = error; throw error; }
    await assertPrivacyRecoveryReplayTarget(client, env);

    // Serialize retries by immutable event identity and sequence. Evidence
    // rows are append-only; row UPDATE locks would require write grants on them.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('privacy-recovery-event:' || $1::uuid::text))",
      [mapping.eventId]
    );
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('privacy-recovery-sequence:' || $1::text))",
      [mapping.sequence]
    );

    // Check an existing receipt before requiring resource mapping: a successful
    // first execution intentionally removed that resource's live row.
    const receiptLookup = await client.query(
      `SELECT ledger_sequence, event_id, event_digest, event_type, outcome_code
         FROM privacy_recovery_replay_receipts
        WHERE ledger_sequence = $1 OR event_id = $2`,
      [mapping.sequence, mapping.eventId]
    );
    const staged = await readStagedEvent(client, mapping);
    if (staged.event_type !== mapping.eventType) throw new Error('privacy_recovery_event_type_mismatch');
    const digest = digestEvent(staged);
    if (receiptLookup.rowCount) {
      const receipt = receiptLookup.rows[0];
      if (receiptLookup.rowCount !== 1 ||
          String(receipt.ledger_sequence) !== String(mapping.sequence) ||
          receipt.event_id !== mapping.eventId ||
          receipt.event_digest !== digest ||
          receipt.event_type !== mapping.eventType) {
        throw new Error('privacy_recovery_replay_receipt_conflict');
      }
      commitAttempted = true;
      await client.query('COMMIT');
      transactionOpen = false;
      commitAttempted = false;
      return { applied: false, alreadyApplied: true, outcome: receipt.outcome_code };
    }

    assertMapping(staged, mapping, pseudonymKey);
    const [outcome, kind] = EVENT_OUTCOMES[mapping.eventType];
    let giftOrder = null;
    if (kind === 'gift_address_draft' || kind === 'gift_order_consent') {
      const order = await client.query(
        'SELECT sender_id, recipient_id FROM gift_delivery_orders WHERE id = $1 AND recipient_id = $2',
        [mapping.resourceId, mapping.subjectUserId]
      );
      if (order.rowCount !== 1) throw new Error('privacy_recovery_gift_address_draft_order_conflict');
      giftOrder = order.rows[0];
      await acquireGiftSafetyUserLocks(client, giftOrder.sender_id, giftOrder.recipient_id);
      await acquireGiftSafetyPairLock(client, giftOrder.sender_id, giftOrder.recipient_id);
    } else {
      await acquireGiftSafetyUserLocks(client, mapping.subjectUserId);
    }
    const account = await client.query(
      'SELECT id FROM users WHERE id = $1',
      [mapping.subjectUserId]
    );
    if (account.rowCount !== 1) throw new Error('privacy_recovery_subject_missing');

    // Recheck after acquiring the same user lock used by live mutations. This
    // closes the concurrent-retry window between the initial receipt lookup
    // and the domain-row lock. The isolated restore admission gate excludes
    // external writers, so the per-user/pair advisory locks serialize replay
    // without requiring UPDATE grants merely to SELECT FOR UPDATE on assets.
    const concurrentReceipt = await client.query(
      `SELECT ledger_sequence, event_id, event_digest, event_type, outcome_code
         FROM privacy_recovery_replay_receipts
        WHERE ledger_sequence = $1 OR event_id = $2`,
      [mapping.sequence, mapping.eventId]
    );
    if (concurrentReceipt.rowCount) {
      const receipt = concurrentReceipt.rows[0];
      if (concurrentReceipt.rowCount !== 1 ||
          String(receipt.ledger_sequence) !== String(mapping.sequence) ||
          receipt.event_id !== mapping.eventId ||
          receipt.event_digest !== digest ||
          receipt.event_type !== mapping.eventType) {
        throw new Error('privacy_recovery_replay_receipt_conflict');
      }
      commitAttempted = true;
      await client.query('COMMIT');
      transactionOpen = false;
      commitAttempted = false;
      return { applied: false, alreadyApplied: true, outcome: receipt.outcome_code };
    }

    if (kind === 'identity_l3_consent') {
      await client.query(
        "SELECT set_config('app.identity_l3_actor_user_id', '', true), set_config('app.identity_l3_reason_code', 'consent_withdrawn', true)"
      );
      const consent = await client.query(
        'SELECT consent_version, withdrawn_at FROM identity_l3_consents WHERE user_id = $1',
        [mapping.subjectUserId]
      );
      if (consent.rowCount !== 1 || consent.rows[0].withdrawn_at) {
        throw new Error('privacy_recovery_identity_l3_consent_state_conflict');
      }
      const withdrawn = await client.query(
        `UPDATE identity_l3_consents
            SET withdrawn_at = statement_timestamp(), updated_at = statement_timestamp()
          WHERE user_id = $1 AND withdrawn_at IS NULL
          RETURNING consent_version, withdrawn_at`,
        [mapping.subjectUserId]
      );
      if (withdrawn.rowCount !== 1) throw new Error('privacy_recovery_identity_l3_consent_withdrawal_conflict');
      await client.query(
        `INSERT INTO identity_l3_consent_events
           (user_id, actor_user_id, event_type, consent_version, occurred_at)
         VALUES ($1, $1, 'withdrawn', $2, $3)`,
        [mapping.subjectUserId, withdrawn.rows[0].consent_version, withdrawn.rows[0].withdrawn_at]
      );
      await client.query(
        `UPDATE identity_l3_upload_tokens
            SET revoked_at = statement_timestamp()
          WHERE user_id = $1 AND consumed_at IS NULL AND revoked_at IS NULL`,
        [mapping.subjectUserId]
      );

      const submissions = await client.query(
        `SELECT id, status, storage_object_key
           FROM identity_l3_submissions
          WHERE user_id = $1
            AND (
              status IN ('draft', 'upload_authorized', 'uploaded', 'processing', 'pending_review', 'approved')
              OR storage_object_key IS NOT NULL
            )
          ORDER BY created_at, id
`,
        [mapping.subjectUserId]
      );
      for (const submission of submissions.rows) {
        if (['draft', 'upload_authorized', 'uploaded', 'processing', 'pending_review'].includes(submission.status)) {
          await client.query(
            "UPDATE identity_l3_submissions SET status = 'withdrawn' WHERE id = $1 AND user_id = $2",
            [submission.id, mapping.subjectUserId]
          );
        } else if (submission.status === 'approved') {
          await client.query(
            "UPDATE identity_l3_submissions SET status = 'revoked', revoked_at = statement_timestamp() WHERE id = $1 AND user_id = $2",
            [submission.id, mapping.subjectUserId]
          );
        }
        if (submission.storage_object_key) {
          await client.query(
            `UPDATE identity_l3_media_purge_jobs
                SET status = 'queued',
                    attempts = 0,
                    next_attempt_at = statement_timestamp(),
                    lease_token = NULL,
                    lease_expires_at = NULL,
                    last_error_code = NULL,
                    updated_at = statement_timestamp()
              WHERE submission_id = $1
                AND user_id = $2
                AND status = 'failed'`,
            [submission.id, mapping.subjectUserId]
          );
        }
      }

      // A terminal submission with retained media must have a durable job
      // created by the database transition trigger. Never bypass that invariant.
      const jobs = await client.query(
        `SELECT s.id AS submission_id, s.storage_object_key, s.status AS submission_status,
                j.id AS purge_job_id, j.status AS purge_status, j.user_id AS purge_user_id
           FROM identity_l3_submissions s
           LEFT JOIN identity_l3_media_purge_jobs j
             ON j.submission_id = s.id
          WHERE s.user_id = $1 AND s.storage_object_key IS NOT NULL
          ORDER BY s.created_at, s.id
`,
        [mapping.subjectUserId]
      );
      for (const job of jobs.rows) {
        if (!job.purge_job_id || job.purge_user_id !== mapping.subjectUserId ||
            job.purge_status === 'completed') {
          throw new Error('privacy_recovery_identity_l3_purge_obligation_missing');
        }
        purgeStoragePaths.push(job.storage_object_key);
      }
      purgeQueueName = 'identity_l3_media';
    } else if (kind === 'photos') {
      const root = await assertPhotoRoot(photoStorageRoot);
      const asset = await client.query(
        'SELECT id, user_id, storage_path FROM photo_assets WHERE id = $1',
        [mapping.resourceId]
      );
      if (asset.rowCount !== 1 || asset.rows[0].user_id !== mapping.subjectUserId) {
        throw new Error('privacy_recovery_photo_owner_or_asset_conflict');
      }
      resolvePrivatePhotoPath(asset.rows[0].storage_path, root);
      replayEffectResourceId = mapping.resourceId;
      purgeQueueName = 'private_photo';
      purgeStoragePaths = [asset.rows[0].storage_path];
      const profile = await client.query(
        'SELECT photo_urls FROM profiles WHERE user_id = $1',
        [mapping.subjectUserId]
      );
      if (profile.rowCount !== 1) throw new Error('privacy_recovery_photo_profile_missing');
      const photoUrl = '/api/photos/' + mapping.resourceId;
      await client.query(
        `UPDATE profiles
            SET photo_urls = array_remove(COALESCE(photo_urls, '{}'::text[]), $2),
                updated_at = statement_timestamp()
          WHERE user_id = $1`,
        [mapping.subjectUserId, photoUrl]
      );
      await queuePrivatePhotoPurges(client, [asset.rows[0].storage_path]);
      await client.query('DELETE FROM photo_assets WHERE id = $1 AND user_id = $2', [mapping.resourceId, mapping.subjectUserId]);
    } else if (kind === 'voice') {
      const root = await ensurePrivateVoiceIntroStorageRoot(voiceStorageRoot);
      const asset = await client.query(
        'SELECT id, user_id, storage_path FROM profile_voice_intros WHERE id = $1',
        [mapping.resourceId]
      );
      if (asset.rowCount !== 1 || asset.rows[0].user_id !== mapping.subjectUserId) {
        throw new Error('privacy_recovery_voice_owner_or_asset_conflict');
      }
      resolvePrivateVoiceIntroPath(asset.rows[0].storage_path, root);
      replayEffectResourceId = mapping.resourceId;
      purgeQueueName = 'private_voice_intro';
      purgeStoragePaths = [asset.rows[0].storage_path];
      await queuePrivateVoiceIntroPurges(client, [asset.rows[0].storage_path]);
      await client.query('DELETE FROM profile_voice_intros WHERE id = $1 AND user_id = $2', [mapping.resourceId, mapping.subjectUserId]);
    } else if (kind === 'gift_address_draft') {
      const current = await client.query(
        `SELECT action, consent_version
           FROM gift_address_draft_consent_events
          WHERE order_id = $1 AND recipient_user_id = $2
          ORDER BY id DESC LIMIT 1`,
        [mapping.resourceId, mapping.subjectUserId]
      );
      if (current.rowCount !== 1 ||
          Number(current.rows[0].consent_version) !== GIFT_ADDRESS_DRAFT_CONSENT_VERSION ||
          !['granted', 'withdrawn'].includes(current.rows[0].action)) {
        throw new Error('privacy_recovery_gift_address_draft_consent_state_conflict');
      }
      if (current.rows[0].action === 'granted') {
        await client.query(
          `SELECT
             set_config('app.privacy_recovery_replay_event_id', $1, true),
             set_config('app.privacy_recovery_replay_subject_user_id', $2, true),
             set_config('app.privacy_recovery_replay_resource_id', $3, true)`,
          [mapping.eventId, mapping.subjectUserId, mapping.resourceId]
        );
        const withdrawn = await withdrawGiftAddressDraft(client, {
          orderId: mapping.resourceId,
          recipientUserId: mapping.subjectUserId,
          actorUserId: null,
          consentVersion: GIFT_ADDRESS_DRAFT_CONSENT_VERSION
        });
        if (!withdrawn.withdrawn) throw new Error('privacy_recovery_gift_address_draft_withdrawal_conflict');
      } else {
        const remainingDraft = await client.query(
          'SELECT order_id FROM gift_address_drafts WHERE order_id = $1 AND recipient_user_id = $2',
          [mapping.resourceId, mapping.subjectUserId]
        );
        if (remainingDraft.rowCount !== 0) {
          throw new Error('privacy_recovery_gift_address_draft_withdrawal_conflict');
        }
      }
      replayEffectResourceId = mapping.resourceId;
    } else if (kind === 'ad_consent') {
      const allOff = {
        adsConsent: false,
        dateOffersConsent: false,
        weddingOffersConsent: false,
        marriagePlanningOptIn: false,
        categoryConsents: {}
      };
      // The Ledger records that at least one purpose was revoked, not which
      // purpose. Conservatively revoke every ad purpose on restore; a fresh
      // explicit grant after restore is required before any ad purpose returns.
      await client.query(
        `INSERT INTO ad_consent_preferences
           (user_id, ads_consent, date_offers_consent, wedding_offers_consent,
            marriage_planning_opt_in, category_consents, consent_version, updated_at)
         VALUES ($1, FALSE, FALSE, FALSE, FALSE, '{}'::jsonb, $2, statement_timestamp())
         ON CONFLICT (user_id) DO UPDATE SET
           ads_consent = FALSE,
           date_offers_consent = FALSE,
           wedding_offers_consent = FALSE,
           marriage_planning_opt_in = FALSE,
           category_consents = '{}'::jsonb,
           consent_version = EXCLUDED.consent_version,
           updated_at = statement_timestamp()`,
        [mapping.subjectUserId, AD_CONSENT_VERSION]
      );
      await client.query(
        `INSERT INTO ad_consent_history
           (user_id, consent_version, preferences)
         VALUES ($1, $2, $3::jsonb)`,
        [mapping.subjectUserId, AD_CONSENT_VERSION, JSON.stringify(allOff)]
      );
    } else if (kind === 'gift_order_consent') {
      const selected = await client.query(
        `SELECT id, sender_id, recipient_id, status, payment_status,
                consent_withdrawn_at, dispatched_at
           FROM gift_delivery_orders
          WHERE id = $1 AND recipient_id = $2
          FOR UPDATE
`,
        [mapping.resourceId, mapping.subjectUserId]
      );
      const order = selected.rows[0];
      if (!order ||
          !['recipient_accepted', 'address_verified'].includes(order.status) ||
          order.consent_withdrawn_at != null ||
          order.dispatched_at != null ||
          !['not_started', 'failed', 'voided'].includes(order.payment_status)) {
        throw new Error('privacy_recovery_gift_order_consent_state_conflict');
      }
      // The order withdrawal can cascade to temporary address-draft consent.
      // Bind that trigger-generated event to this already imported Ledger event
      // so replay does not enqueue a duplicate outbound event.
      await client.query(
        `SELECT
           set_config('app.privacy_recovery_replay_event_id', $1, true),
           set_config('app.privacy_recovery_replay_subject_user_id', $2, true),
           set_config('app.privacy_recovery_replay_resource_id', $3, true)`,
        [mapping.eventId, mapping.subjectUserId, mapping.resourceId]
      );
      const updated = await client.query(
        `UPDATE gift_delivery_orders
            SET status = 'cancelled',
                consent_withdrawn_at = $3,
                address_vault_ref = NULL,
                address_verified_at = NULL,
                updated_at = statement_timestamp()
          WHERE id = $1
            AND recipient_id = $2
            AND status IN ('recipient_accepted', 'address_verified')
            AND consent_withdrawn_at IS NULL
          RETURNING id`,
        [mapping.resourceId, mapping.subjectUserId, staged.occurred_at]
      );
      if (updated.rowCount !== 1) {
        throw new Error('privacy_recovery_gift_order_consent_state_conflict');
      }
      await revokeGiftAddressVaultEntry(client, {
        orderId: mapping.resourceId,
        recipientUserId: mapping.subjectUserId,
        actorUserId: mapping.subjectUserId
      });
      await client.query(
        `INSERT INTO gift_delivery_order_events
           (order_id, actor_user_id, actor_type, event_type, from_status, to_status, created_at)
         VALUES ($1, $2, 'recipient', 'consent_withdrawn', $3, 'cancelled', $4)`,
        [mapping.resourceId, mapping.subjectUserId, order.status, staged.occurred_at]
      );
      replayEffectResourceId = mapping.resourceId;
    } else {
      const root = await ensurePrivateVoiceIntroStorageRoot(voiceStorageRoot);
      const consent = await client.query(
        'SELECT consent_version, withdrawn_at FROM profile_voice_intro_consents WHERE user_id = $1',
        [mapping.subjectUserId]
      );
      if (consent.rowCount !== 1 || consent.rows[0].withdrawn_at) {
        throw new Error('privacy_recovery_voice_consent_state_conflict');
      }
      const assets = await client.query(
        'SELECT id, storage_path FROM profile_voice_intros WHERE user_id = $1 ORDER BY id',
        [mapping.subjectUserId]
      );
      for (const asset of assets.rows) resolvePrivateVoiceIntroPath(asset.storage_path, root);
      purgeQueueName = 'private_voice_intro';
      purgeStoragePaths = assets.rows.map(asset => asset.storage_path);
      await queuePrivateVoiceIntroPurges(client, assets.rows.map(asset => asset.storage_path));
      await client.query('DELETE FROM profile_voice_intros WHERE user_id = $1', [mapping.subjectUserId]);
      const withdrawn = await client.query(
        `UPDATE profile_voice_intro_consents
            SET withdrawn_at = statement_timestamp(), updated_at = statement_timestamp()
          WHERE user_id = $1
          RETURNING consent_version, withdrawn_at`,
        [mapping.subjectUserId]
      );
      await client.query(
        `INSERT INTO profile_voice_intro_consent_events
           (user_id, actor_user_id, event_type, consent_version, occurred_at)
         VALUES ($1, $1, 'withdrawn', $2, $3)`,
        [mapping.subjectUserId, withdrawn.rows[0].consent_version, withdrawn.rows[0].withdrawn_at]
      );
    }

    await client.query(
      `INSERT INTO privacy_recovery_replay_receipts
         (ledger_sequence, event_id, event_digest, event_type, outcome_code)
       VALUES ($1, $2, $3, $4, $5)`,
      [mapping.sequence, mapping.eventId, digest, mapping.eventType, outcome]
    );
    await client.query(
      `INSERT INTO privacy_recovery_replay_effects
         (ledger_sequence, event_id, event_type, subject_user_id, resource_id, purge_count)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [mapping.sequence, mapping.eventId, mapping.eventType, mapping.subjectUserId, replayEffectResourceId, purgeStoragePaths.length]
    );
    if (purgeQueueName && purgeStoragePaths.length) {
      const obligations = purgeStoragePaths.map(storagePath => [
        mapping.sequence,
        mapping.eventId,
        purgeQueueName,
        createHash('sha256').update(storagePath, 'utf8').digest('hex')
      ]);
      await client.query(
        `INSERT INTO privacy_recovery_replay_purge_obligations
           (ledger_sequence, event_id, queue_name, storage_path_sha256)
         SELECT item.ledger_sequence, item.event_id, item.queue_name, item.storage_path_sha256
           FROM jsonb_to_recordset($1::jsonb) AS item(
             ledger_sequence BIGINT, event_id UUID, queue_name TEXT, storage_path_sha256 TEXT
           )`,
        [JSON.stringify(obligations)]
      );
    }
    commitAttempted = true;
    await client.query('COMMIT');
    transactionOpen = false;
    commitAttempted = false;
    return { applied: true, alreadyApplied: false, outcome };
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
}
