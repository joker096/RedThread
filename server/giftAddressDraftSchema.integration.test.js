import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { purgeExpiredGiftAddressDrafts } from './giftAddressDraftPurge.js';

const { Pool } = pg;

test('temporary gift address drafts are isolated, consent-bound, and purged on state changes and TTL', {
  skip: !process.env.DATABASE_URL,
  timeout: 15_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  const client = await pool.connect();
  await client.query('SELECT pg_advisory_lock(434236)');
  const senderId = randomUUID();
  const recipientId = randomUUID();
  const matchId = randomUUID();
  const orderId = randomUUID();
  const ttlOrderId = randomUUID();
  const accountDeleteOrderId = randomUUID();
  const matchPurgeOrderId = randomUUID();
  const auditActorId = randomUUID();
  try {
    const installed = await client.query(`
      SELECT
        to_regclass('gift_address_drafts') IS NOT NULL AS drafts,
        to_regclass('gift_address_draft_consent_events') IS NOT NULL AS consents,
        EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'gift_address_draft_scope_guard' AND NOT tgisinternal) AS scope_guard,
        EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'gift_address_drafts_require_terminal_consent' AND NOT tgisinternal) AS draft_delete_guard,
        EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'gift_orders_purge_temporary_address_draft' AND NOT tgisinternal) AS order_purge,
        EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'users_purge_inactive_gift_address_drafts' AND NOT tgisinternal) AS account_purge,
        EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'matches_purge_inactive_gift_address_drafts' AND NOT tgisinternal) AS match_purge,
        EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'user_blocks_purge_gift_address_drafts' AND NOT tgisinternal) AS block_purge,
        EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'user_reports_purge_gift_address_drafts' AND NOT tgisinternal) AS report_purge,
        EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'user_safety_screenings_purge_gift_address_drafts' AND NOT tgisinternal) AS screening_purge,
        pg_get_functiondef('purge_gift_address_drafts_for_safety_scope(uuid,uuid)'::regprocedure) LIKE '%revoke_gift_address_draft_consents_for_orders%' AND pg_get_functiondef('revoke_gift_address_draft_consents_for_orders(uuid[])'::regprocedure) LIKE '%ORDER BY o.id%' AND pg_get_functiondef('revoke_gift_address_draft_consents_for_orders(uuid[])'::regprocedure) LIKE '%FOR UPDATE%' AS safety_scope_order_lock,
        to_regclass('privacy_recovery_ledger_intents') IS NOT NULL AS ledger_intents,
        EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'gift_draft_auto_withdrawal_ledger_intent' AND NOT tgisinternal) AS ledger_intent_trigger
    `);
    assert.deepEqual(installed.rows[0], {
      drafts: true, consents: true, scope_guard: true, draft_delete_guard: true, order_purge: true,
      account_purge: true, match_purge: true, block_purge: true,
      report_purge: true, screening_purge: true, safety_scope_order_lock: true,
      ledger_intents: true, ledger_intent_trigger: true
    });

    const consentActorConstraint = await client.query(
      `SELECT conname FROM pg_constraint
        WHERE conrelid = 'gift_address_draft_consent_events'::regclass
          AND conname = 'gift_address_draft_consent_grant_actor_required_check'`
    );
    assert.equal(consentActorConstraint.rowCount, 1,
      'migration 251 must require a recipient actor for granted consent');

    await client.query('BEGIN');
    await client.query(
      `INSERT INTO users (id, email, role, status, email_verified_at)
       VALUES ($1, $2, 'member', 'active', NOW()), ($3, $4, 'member', 'active', NOW())`,
      [senderId, `draft-sender-${senderId}@example.invalid`, recipientId, `draft-recipient-${recipientId}@example.invalid`]
    );
    await client.query(
      `INSERT INTO matches (id, user_a_id, user_b_id, status, created_at)
       VALUES ($1, LEAST($2::uuid, $3::uuid), GREATEST($2::uuid, $3::uuid), 'active', NOW())`,
      [matchId, senderId, recipientId]
    );

    for (const id of [orderId, ttlOrderId, accountDeleteOrderId]) {
      await client.query(
        `INSERT INTO gift_delivery_orders
           (id, match_id, sender_id, recipient_id, product_name_snapshot, product_category,
            total_minor_units, currency, idempotency_key, status, payment_status,
            recipient_consent_at, recipient_consent_version)
         VALUES ($1, $2, $3, $4, 'Temporary draft test', 'chocolate',
                 1000, 'GEL', $5, 'recipient_accepted', 'not_started', NOW(), 1)`,
        [id, matchId, senderId, recipientId, 'draft-' + id]
      );
      await client.query(
        `INSERT INTO gift_address_draft_consent_events
           (order_id, recipient_user_id, consent_version, action, actor_user_id)
         VALUES ($1, $2, 1, 'granted', $2)`,
        [id, recipientId]
      );
    }

    await client.query('SAVEPOINT missing_consent_actor');
    await assert.rejects(
      client.query(
        `INSERT INTO gift_address_draft_consent_events
           (order_id, recipient_user_id, consent_version, action, actor_user_id)
         VALUES ($1, $2, 1, 'granted', NULL)`,
        [orderId, recipientId]
      ),
      error => error.code === '23514',
      'granted consent must not pass with a missing actor'
    );
    await client.query('ROLLBACK TO SAVEPOINT missing_consent_actor');
    await client.query('RELEASE SAVEPOINT missing_consent_actor');

    const nonce = Buffer.alloc(12, 11);
    const tag = Buffer.alloc(16, 12);
    const ciphertext = Buffer.from('AES-GCM-ciphertext-only');
    await client.query(
      `INSERT INTO gift_address_drafts
         (order_id, recipient_user_id, key_version, nonce, auth_tag, ciphertext, expires_at)
       VALUES ($1, $2, 'draft-v1', $3, $4, $5, NOW() + INTERVAL '1 hour')`,
      [orderId, recipientId, nonce, tag, ciphertext]
    );
    await client.query(
      `INSERT INTO gift_address_drafts
         (order_id, recipient_user_id, key_version, nonce, auth_tag, ciphertext, created_at, expires_at)
       VALUES ($1, $2, 'draft-v1', $3, $4, $5, NOW() - INTERVAL '2 hours', NOW() - INTERVAL '1 hour')`,
      [ttlOrderId, recipientId, nonce, tag, ciphertext]
    );
    await client.query(
      `INSERT INTO gift_address_drafts
         (order_id, recipient_user_id, key_version, nonce, auth_tag, ciphertext, expires_at)
       VALUES ($1, $2, 'draft-v1', $3, $4, $5, NOW() + INTERVAL '1 hour')`,
      [accountDeleteOrderId, recipientId, nonce, tag, ciphertext]
    );

    await client.query('SAVEPOINT reject_draft_delete_without_withdrawal');
    await assert.rejects(
      client.query('DELETE FROM gift_address_drafts WHERE order_id = $1', [orderId]),
      error => error.code === '23514' &&
        error.constraint === 'gift_address_draft_delete_requires_terminal_consent',
      'raw ciphertext deletion must not leave the latest consent granted'
    );
    await client.query('ROLLBACK TO SAVEPOINT reject_draft_delete_without_withdrawal');
    await client.query('RELEASE SAVEPOINT reject_draft_delete_without_withdrawal');

    await client.query('SAVEPOINT immutable_consent');
    await assert.rejects(
      client.query(
        `UPDATE gift_address_draft_consent_events SET action = 'withdrawn' WHERE order_id = $1`,
        [orderId]
      ),
      error => error.code === '23514',
      'consent events must be append-only'
    );
    await client.query('ROLLBACK TO SAVEPOINT immutable_consent');
    await client.query('RELEASE SAVEPOINT immutable_consent');
    await client.query('COMMIT');

    const mainOrder = await client.query(
      'SELECT status, address_vault_ref, address_verified_at FROM gift_delivery_orders WHERE id = $1',
      [orderId]
    );
    assert.equal(mainOrder.rows[0].status, 'recipient_accepted');
    assert.equal(mainOrder.rows[0].address_vault_ref, null);
    assert.equal(mainOrder.rows[0].address_verified_at, null);

    await client.query('BEGIN');
    await client.query('SAVEPOINT forbid_main_vault_write');
    await assert.rejects(
      client.query(
        `INSERT INTO gift_address_vault_entries
           (order_id, recipient_user_id, key_version, nonce, auth_tag, ciphertext)
         VALUES ($1, $2, 'draft-must-not-enter-vault', $3, $4, $5)`,
        [orderId, recipientId, Buffer.alloc(12, 1), Buffer.alloc(16, 2), Buffer.from('temporary-draft')]
      ),
      error => error.code === '23514',
      'the database must reject even a transient write of a recipient_accepted draft into the verified-address Vault'
    );
    await client.query('ROLLBACK TO SAVEPOINT forbid_main_vault_write');
    await client.query('RELEASE SAVEPOINT forbid_main_vault_write');
    await client.query('COMMIT');

    await client.query('BEGIN');
    await client.query('SAVEPOINT wrong_recipient');
    await assert.rejects(
      client.query(
        `INSERT INTO gift_address_drafts
           (order_id, recipient_user_id, key_version, nonce, auth_tag, ciphertext, expires_at)
         VALUES ($1, $2, 'draft-v1', $3, $4, $5, NOW() + INTERVAL '1 hour')`,
        [orderId, senderId, nonce, tag, ciphertext]
      ),
      error => error.code === '23514'
    );
    await client.query('ROLLBACK TO SAVEPOINT wrong_recipient');
    await client.query('RELEASE SAVEPOINT wrong_recipient');
    await client.query('COMMIT');

    const purged = await purgeExpiredGiftAddressDrafts(pool, { batchSize: 10 });
    assert.deepEqual(purged, { purged: 1 });
    const ttlState = await client.query(
      `SELECT d.order_id, latest.action
         FROM gift_address_drafts d
         JOIN LATERAL (
           SELECT action FROM gift_address_draft_consent_events
            WHERE order_id = d.order_id ORDER BY id DESC LIMIT 1
         ) latest ON TRUE
        WHERE d.order_id = $1`,
      [ttlOrderId]
    );
    assert.equal(ttlState.rowCount, 0);
    const ttlConsent = await client.query(
      'SELECT action FROM gift_address_draft_consent_events WHERE order_id = $1 ORDER BY id DESC LIMIT 1',
      [ttlOrderId]
    );
    assert.equal(ttlConsent.rows[0].action, 'expired');

    await client.query('BEGIN');
    await client.query(`UPDATE gift_delivery_orders SET status = 'cancelled' WHERE id = $1`, [orderId]);
    const [draft, consent] = await Promise.all([
      client.query('SELECT 1 FROM gift_address_drafts WHERE order_id = $1', [orderId]),
      client.query('SELECT action FROM gift_address_draft_consent_events WHERE order_id = $1 ORDER BY id DESC LIMIT 1', [orderId])
    ]);
    assert.equal(draft.rowCount, 0, 'leaving recipient_accepted must physically remove the ciphertext row');
    assert.equal(consent.rows[0].action, 'withdrawn');
    const stagedOrderWithdrawal = await client.query(
      `SELECT event_type, subject_user_id, resource_id, occurred_at
         FROM privacy_recovery_ledger_intents WHERE resource_id = $1`,
      [orderId]
    );
    assert.equal(stagedOrderWithdrawal.rowCount, 1,
      'database-triggered order safety withdrawal must stage a Ledger intent in the same transaction');
    assert.equal(stagedOrderWithdrawal.rows[0].event_type, 'gift_address_draft_consent_withdrawn');
    assert.equal(stagedOrderWithdrawal.rows[0].subject_user_id, recipientId);
    assert.equal(stagedOrderWithdrawal.rows[0].resource_id, orderId);
    await client.query('ROLLBACK');
    const rolledBackIntent = await client.query(
      'SELECT 1 FROM privacy_recovery_ledger_intents WHERE resource_id = $1', [orderId]
    );
    assert.equal(rolledBackIntent.rowCount, 0,
      'a rolled-back domain withdrawal must not leave a Ledger intent');

    await client.query('BEGIN');
    await client.query(
      `INSERT INTO gift_delivery_orders
         (id, match_id, sender_id, recipient_id, product_name_snapshot, product_category,
          total_minor_units, currency, idempotency_key, status, payment_status,
          recipient_consent_at, recipient_consent_version)
       VALUES ($1, $2, $3, $4, 'Match deactivation test', 'chocolate',
               1000, 'GEL', $5, 'recipient_accepted', 'not_started', NOW(), 1)`,
      [matchPurgeOrderId, matchId, senderId, recipientId, 'draft-' + matchPurgeOrderId]
    );
    await client.query(
      `INSERT INTO gift_address_draft_consent_events
         (order_id, recipient_user_id, consent_version, action, actor_user_id)
       VALUES ($1, $2, 1, 'granted', $2)`,
      [matchPurgeOrderId, recipientId]
    );
    await client.query(
      `INSERT INTO gift_address_drafts
         (order_id, recipient_user_id, key_version, nonce, auth_tag, ciphertext, expires_at)
       VALUES ($1, $2, 'draft-v1', $3, $4, $5, NOW() + INTERVAL '1 hour')`,
      [matchPurgeOrderId, recipientId, nonce, tag, ciphertext]
    );
    await client.query(`UPDATE matches SET status = 'blocked' WHERE id = $1`, [matchId]);
    const [matchDraft, matchConsent] = await Promise.all([
      client.query('SELECT 1 FROM gift_address_drafts WHERE order_id = $1', [matchPurgeOrderId]),
      client.query('SELECT action FROM gift_address_draft_consent_events WHERE order_id = $1 ORDER BY id DESC LIMIT 1', [matchPurgeOrderId])
    ]);
    assert.equal(matchDraft.rowCount, 0, 'match deactivation must delete the temporary ciphertext');
    assert.equal(matchConsent.rows[0].action, 'withdrawn');
    await client.query('ROLLBACK');

    // High-risk screening must physically purge existing ciphertext and
    // the database scope guard must reject any later direct write.
    await client.query('BEGIN');
    const screeningRecipientId = randomUUID();
    const screeningMatchId = randomUUID();
    const screeningOrderId = randomUUID();
    await client.query(
      `INSERT INTO users (id, email, role, status, email_verified_at)
       VALUES ($1, $2, 'member', 'active', NOW())`,
      [screeningRecipientId, `draft-screening-${screeningRecipientId}@example.invalid`]
    );
    await client.query(
      `INSERT INTO matches (id, user_a_id, user_b_id, status, created_at)
       VALUES ($1, LEAST($2::uuid, $3::uuid), GREATEST($2::uuid, $3::uuid), 'active', NOW())`,
      [screeningMatchId, senderId, screeningRecipientId]
    );
    await client.query(
      `INSERT INTO gift_delivery_orders
         (id, match_id, sender_id, recipient_id, product_name_snapshot, product_category,
          total_minor_units, currency, idempotency_key, status, payment_status,
          recipient_consent_at, recipient_consent_version)
       VALUES ($1, $2, $3, $4, 'Screening purge test', 'chocolate',
               1000, 'GEL', $5, 'recipient_accepted', 'not_started', NOW(), 1)`,
      [screeningOrderId, screeningMatchId, senderId, screeningRecipientId, 'draft-' + screeningOrderId]
    );
    await client.query(
      `INSERT INTO gift_address_draft_consent_events
         (order_id, recipient_user_id, consent_version, action, actor_user_id)
       VALUES ($1, $2, 1, 'granted', $2)`,
      [screeningOrderId, screeningRecipientId]
    );
    await client.query(
      `INSERT INTO gift_address_drafts
         (order_id, recipient_user_id, key_version, nonce, auth_tag, ciphertext, expires_at)
       VALUES ($1, $2, 'draft-v1', $3, $4, $5, NOW() + INTERVAL '1 hour')`,
      [screeningOrderId, screeningRecipientId, nonce, tag, ciphertext]
    );
    await client.query(
      `INSERT INTO user_safety_screenings (user_id, scope, severity, review_status)
       VALUES ($1, 'profile', 'high', 'pending')`,
      [screeningRecipientId]
    );
    const [screeningDraft, screeningConsent] = await Promise.all([
      client.query('SELECT 1 FROM gift_address_drafts WHERE order_id = $1', [screeningOrderId]),
      client.query('SELECT action FROM gift_address_draft_consent_events WHERE order_id = $1 ORDER BY id DESC LIMIT 1', [screeningOrderId])
    ]);
    assert.equal(screeningDraft.rowCount, 0, 'high-risk screening must physically delete temporary ciphertext');
    assert.equal(screeningConsent.rows[0].action, 'withdrawn');
    const screeningIntent = await client.query(
      'SELECT subject_user_id, resource_id FROM privacy_recovery_ledger_intents WHERE resource_id = $1',
      [screeningOrderId]
    );
    assert.equal(screeningIntent.rowCount, 1,
      'high-risk screening withdrawal must stage its Ledger intent in the same transaction');
    assert.equal(screeningIntent.rows[0].subject_user_id, screeningRecipientId);

    // Simulate an internal caller attempting to re-grant and bypass the API.
    await client.query(
      `INSERT INTO gift_address_draft_consent_events
         (order_id, recipient_user_id, consent_version, action, actor_user_id)
       VALUES ($1, $2, 1, 'granted', $2)`,
      [screeningOrderId, screeningRecipientId]
    );
    await client.query('SAVEPOINT high_risk_scope_guard');
    await assert.rejects(
      client.query(
        `INSERT INTO gift_address_drafts
           (order_id, recipient_user_id, key_version, nonce, auth_tag, ciphertext, expires_at)
         VALUES ($1, $2, 'draft-v1', $3, $4, $5, NOW() + INTERVAL '1 hour')`,
        [screeningOrderId, screeningRecipientId, nonce, tag, ciphertext]
      ),
      error => error.code === '23514',
      'database scope guard must reject writes while a high-risk screening is active'
    );
    await client.query('ROLLBACK TO SAVEPOINT high_risk_scope_guard');
    await client.query('ROLLBACK');

    await client.query("UPDATE users SET status = 'deleted', updated_at = NOW() WHERE id = $1", [recipientId]);
    const [deletedDraft, deletedConsent] = await Promise.all([
      client.query('SELECT 1 FROM gift_address_drafts WHERE order_id = $1', [accountDeleteOrderId]),
      client.query('SELECT action FROM gift_address_draft_consent_events WHERE order_id = $1 ORDER BY id DESC LIMIT 1', [accountDeleteOrderId])
    ]);
    assert.equal(deletedDraft.rowCount, 0, 'account tombstoning must delete temporary ciphertext');
    assert.equal(deletedConsent.rows[0].action, 'withdrawn');
    const accountIntent = await client.query(
      'SELECT subject_user_id, resource_id FROM privacy_recovery_ledger_intents WHERE resource_id = $1',
      [accountDeleteOrderId]
    );
    assert.equal(accountIntent.rowCount, 1,
      'account tombstoning must stage its automatic draft-withdrawal Ledger intent');
    assert.equal(accountIntent.rows[0].subject_user_id, recipientId);

    // Replaying the same imported off-host withdrawal must preserve the
    // original unknown actor and must not create a second outbound Ledger intent.
    await client.query('BEGIN');
    const replayEventId = randomUUID();
    await client.query('SAVEPOINT invalid_gift_replay_resource');
    await assert.rejects(
      client.query(
        `INSERT INTO privacy_recovery_events
           (ledger_sequence, event_id, schema_version, event_type, subject_ref, resource_ref, occurred_at, received_at)
         VALUES (
           (SELECT COALESCE(MAX(ledger_sequence), 0) + 1 FROM privacy_recovery_events),
           $1, 1, 'gift_address_draft_consent_withdrawn', $2, NULL, NOW(), NOW()
         )`,
        [randomUUID(), 'a'.repeat(64)]
      ),
      /privacy_recovery_events_draft_resource_check/
    );
    await client.query('ROLLBACK TO SAVEPOINT invalid_gift_replay_resource');
    await client.query('RELEASE SAVEPOINT invalid_gift_replay_resource');
    await client.query(
      `INSERT INTO privacy_recovery_events
         (ledger_sequence, event_id, schema_version, event_type, subject_ref, resource_ref, occurred_at, received_at)
       VALUES (
         (SELECT COALESCE(MAX(ledger_sequence), 0) + 1 FROM privacy_recovery_events),
         $1, 1, 'gift_address_draft_consent_withdrawn', $2, $3, NOW(), NOW()
       )`,
      [replayEventId, 'a'.repeat(64), 'b'.repeat(64)]
    );
    await client.query('SAVEPOINT mismatched_replay_mapping');
    await client.query(
      `SELECT
         set_config('app.privacy_recovery_replay_event_id', $1, true),
         set_config('app.privacy_recovery_replay_subject_user_id', $2, true),
         set_config('app.privacy_recovery_replay_resource_id', $3, true)`,
      [replayEventId, senderId, accountDeleteOrderId]
    );
    await assert.rejects(
      client.query(
        `INSERT INTO gift_address_draft_consent_events
           (order_id, recipient_user_id, consent_version, action, actor_user_id)
         VALUES ($1, $2, 1, 'withdrawn', NULL)`,
        [accountDeleteOrderId, recipientId]
      ),
      error => error.code === '23514',
      'an imported event cannot suppress Ledger staging when its replay subject context names another user'
    );
    await client.query('ROLLBACK TO SAVEPOINT mismatched_replay_mapping');
    await client.query('RELEASE SAVEPOINT mismatched_replay_mapping');
    await client.query(
      `SELECT
         set_config('app.privacy_recovery_replay_event_id', $1, true),
         set_config('app.privacy_recovery_replay_subject_user_id', $2, true),
         set_config('app.privacy_recovery_replay_resource_id', $3, true)`,
      [replayEventId, recipientId, accountDeleteOrderId]
    );
    const intentCountBeforeReplay = await client.query(
      'SELECT COUNT(*)::int AS count FROM privacy_recovery_ledger_intents WHERE resource_id = $1',
      [accountDeleteOrderId]
    );
    await client.query(
      `INSERT INTO gift_address_draft_consent_events
         (order_id, recipient_user_id, consent_version, action, actor_user_id)
       VALUES ($1, $2, 1, 'withdrawn', NULL)`,
      [accountDeleteOrderId, recipientId]
    );
    const replayedConsent = await client.query(
      'SELECT actor_user_id, actor_ref FROM gift_address_draft_consent_events WHERE order_id = $1 ORDER BY id DESC LIMIT 1',
      [accountDeleteOrderId]
    );
    assert.equal(replayedConsent.rows[0].actor_user_id, null);
    assert.equal(replayedConsent.rows[0].actor_ref, null);
    const intentCountAfterReplay = await client.query(
      'SELECT COUNT(*)::int AS count FROM privacy_recovery_ledger_intents WHERE resource_id = $1',
      [accountDeleteOrderId]
    );
    assert.equal(intentCountAfterReplay.rows[0].count, intentCountBeforeReplay.rows[0].count,
      'replay must not emit a duplicate automatic-withdrawal intent');
    await client.query('ROLLBACK');

    // A non-recipient actor can be erased without rewriting immutable consent history.
    await client.query('BEGIN');
    await client.query(
      "INSERT INTO users (id, email, role, status, email_verified_at) VALUES ($1, $2, 'member', 'active', NOW())",
      [auditActorId, `draft-audit-actor-${auditActorId}@example.invalid`]
    );
    await client.query(
      `INSERT INTO gift_address_draft_consent_events
         (order_id, recipient_user_id, consent_version, action, actor_user_id)
       VALUES ($1, $2, 1, 'withdrawn', $3)`,
      [accountDeleteOrderId, recipientId, auditActorId]
    );
    const actorSnapshotBefore = await client.query(
      'SELECT actor_user_id, actor_ref FROM gift_address_draft_consent_events WHERE order_id = $1 ORDER BY id DESC LIMIT 1',
      [accountDeleteOrderId]
    );
    assert.equal(actorSnapshotBefore.rows[0].actor_user_id, auditActorId);
    assert.equal(actorSnapshotBefore.rows[0].actor_ref, auditActorId);
    const explicitWithdrawalIntent = await client.query(
      'SELECT 1 FROM privacy_recovery_ledger_intents WHERE resource_id = $1 AND subject_user_id = $2',
      [accountDeleteOrderId, recipientId]
    );
    assert.equal(explicitWithdrawalIntent.rowCount, 1,
      'the pre-existing system withdrawal is queued independently of a later explicit actor event');

    await client.query(
      `INSERT INTO gift_delivery_order_events
         (order_id, actor_user_id, actor_type, event_type, metadata)
       VALUES ($1, $2, 'system', 'safety_hold', '{}'::jsonb)`,
      [accountDeleteOrderId, auditActorId]
    );
    const giftEventBefore = await client.query(
      'SELECT actor_user_id, actor_ref FROM gift_delivery_order_events WHERE order_id = $1 ORDER BY id DESC LIMIT 1',
      [accountDeleteOrderId]
    );
    assert.equal(giftEventBefore.rows[0].actor_user_id, auditActorId);
    assert.equal(giftEventBefore.rows[0].actor_ref, auditActorId);

    await client.query('SAVEPOINT forbid_direct_gift_event_actor_null');
    await assert.rejects(
      client.query(
        'UPDATE gift_delivery_order_events SET actor_user_id = NULL WHERE order_id = $1 AND actor_user_id = $2',
        [accountDeleteOrderId, auditActorId]
      ),
      error => error.code === '55000',
      'direct gift-event actor nulling must be rejected'
    );
    await client.query('ROLLBACK TO SAVEPOINT forbid_direct_gift_event_actor_null');
    await client.query('RELEASE SAVEPOINT forbid_direct_gift_event_actor_null');

    await client.query('SAVEPOINT forbid_direct_actor_null');
    await assert.rejects(
      client.query(
        'UPDATE gift_address_draft_consent_events SET actor_user_id = NULL WHERE order_id = $1 AND actor_user_id = $2',
        [accountDeleteOrderId, auditActorId]
      ),
      error => error.code === '23514',
      'direct actor nulling must not imitate the FK account-erasure action'
    );
    await client.query('ROLLBACK TO SAVEPOINT forbid_direct_actor_null');
    await client.query('RELEASE SAVEPOINT forbid_direct_actor_null');

    await client.query('DELETE FROM users WHERE id = $1', [auditActorId]);
    const actorSnapshotAfter = await client.query(
      'SELECT actor_user_id, actor_ref FROM gift_address_draft_consent_events WHERE order_id = $1 ORDER BY id DESC LIMIT 1',
      [accountDeleteOrderId]
    );
    assert.equal(actorSnapshotAfter.rows[0].actor_user_id, null,
      'FK account erasure may clear only the live actor reference');
    assert.equal(actorSnapshotAfter.rows[0].actor_ref, auditActorId,
      'immutable actor snapshot must preserve original provenance');

    const giftEventAfter = await client.query(
      'SELECT actor_user_id, actor_ref FROM gift_delivery_order_events WHERE order_id = $1 ORDER BY id DESC LIMIT 1',
      [accountDeleteOrderId]
    );
    assert.equal(giftEventAfter.rows[0].actor_user_id, null,
      'FK account erasure may clear only the gift-event live actor reference');
    assert.equal(giftEventAfter.rows[0].actor_ref, auditActorId,
      'gift-event actor provenance must remain immutable after account erasure');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.query('ALTER TABLE gift_address_draft_consent_events DISABLE TRIGGER gift_address_draft_consent_events_immutable').catch(() => {});
    await client.query('ALTER TABLE gift_delivery_order_events DISABLE TRIGGER gift_delivery_order_events_append_only').catch(() => {});
    await client.query('ALTER TABLE gift_delivery_orders DISABLE TRIGGER gift_delivery_orders_no_delete').catch(() => {});
    await client.query(
      `INSERT INTO gift_address_draft_consent_events
         (order_id, recipient_user_id, consent_version, action, actor_user_id)
       SELECT d.order_id, d.recipient_user_id, latest.consent_version, 'withdrawn', NULL
         FROM gift_address_drafts d
         JOIN LATERAL (
           SELECT action, consent_version
             FROM gift_address_draft_consent_events
            WHERE order_id = d.order_id AND recipient_user_id = d.recipient_user_id
            ORDER BY id DESC LIMIT 1
         ) latest ON latest.action = 'granted'
        WHERE d.order_id = ANY($1::uuid[])`,
      [[orderId, ttlOrderId, accountDeleteOrderId, matchPurgeOrderId]]
    ).catch(() => {});
    await client.query('DELETE FROM privacy_recovery_ledger_intents WHERE resource_id = ANY($1::uuid[])', [[orderId, ttlOrderId, accountDeleteOrderId, matchPurgeOrderId]]).catch(() => {});
    await client.query('DELETE FROM gift_address_drafts WHERE order_id = ANY($1::uuid[])', [[orderId, ttlOrderId, accountDeleteOrderId, matchPurgeOrderId]]).catch(() => {});
    await client.query('DELETE FROM gift_address_draft_consent_events WHERE order_id = ANY($1::uuid[])', [[orderId, ttlOrderId, accountDeleteOrderId, matchPurgeOrderId]]).catch(() => {});
    await client.query('DELETE FROM gift_delivery_order_events WHERE order_id = ANY($1::uuid[])', [[orderId, ttlOrderId, accountDeleteOrderId, matchPurgeOrderId]]).catch(() => {});
    await client.query('DELETE FROM gift_delivery_orders WHERE id = ANY($1::uuid[])', [[orderId, ttlOrderId, accountDeleteOrderId, matchPurgeOrderId]]).catch(() => {});
    await client.query('DELETE FROM users WHERE id = $1', [auditActorId]).catch(() => {});
    await client.query('DELETE FROM matches WHERE id = $1', [matchId]).catch(() => {});
    await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[senderId, recipientId]]).catch(() => {});
    await client.query('ALTER TABLE gift_address_draft_consent_events ENABLE TRIGGER gift_address_draft_consent_events_immutable').catch(() => {});
    await client.query('ALTER TABLE gift_delivery_order_events ENABLE TRIGGER gift_delivery_order_events_append_only').catch(() => {});
    await client.query('ALTER TABLE gift_delivery_orders ENABLE TRIGGER gift_delivery_orders_no_delete').catch(() => {});
    await client.query('SELECT pg_advisory_unlock(434236)').catch(() => {});
    client.release();
    await pool.end();
  }
});


test('automatic gift-draft withdrawals enqueue Ledger intents while validated replay withdrawals do not', {
  skip: !process.env.DATABASE_URL,
  timeout: 15_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const client = await pool.connect();
  await client.query('SELECT pg_advisory_lock(434236)');
  const senderId = randomUUID();
  const recipientId = randomUUID();
  const matchId = randomUUID();
  const replayOrderId = randomUUID();
  const invalidOrderId = randomUUID();
  const automaticOrderId = randomUUID();
  const safetyOrderId = randomUUID();
  const replayEventId = randomUUID();
  const invalidEventId = randomUUID();
  const sequence = (BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000))).toString();
  const occurredAt = new Date();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO users (id, email, role, status, email_verified_at)
       VALUES ($1, $2, 'member', 'active', NOW()), ($3, $4, 'member', 'active', NOW())`,
      [senderId, `replay-sender-${senderId}@example.invalid`, recipientId, `replay-recipient-${recipientId}@example.invalid`]
    );
    await client.query(
      `INSERT INTO matches (id, user_a_id, user_b_id, status, created_at)
       VALUES ($1, LEAST($2::uuid, $3::uuid), GREATEST($2::uuid, $3::uuid), 'active', NOW())`,
      [matchId, senderId, recipientId]
    );
    for (const orderId of [replayOrderId, invalidOrderId, automaticOrderId, safetyOrderId]) {
      await client.query(
        `INSERT INTO gift_delivery_orders
           (id, match_id, sender_id, recipient_id, product_name_snapshot, product_category,
            total_minor_units, currency, idempotency_key, status, payment_status,
            recipient_consent_at, recipient_consent_version)
         VALUES ($1, $2, $3, $4, 'Replay intent test', 'chocolate',
                 1000, 'GEL', $5, 'recipient_accepted', 'not_started', NOW(), 1)`,
        [orderId, matchId, senderId, recipientId, 'replay-intent-' + orderId]
      );
      await client.query(
        `INSERT INTO gift_address_draft_consent_events
           (order_id, recipient_user_id, consent_version, action, actor_user_id)
         VALUES ($1, $2, 1, 'granted', $2)`,
        [orderId, recipientId]
      );
    }

    for (const [eventId, eventSequence] of [
      [replayEventId, sequence],
      [invalidEventId, (BigInt(sequence) + 1n).toString()]
    ]) {
      await client.query(
        `INSERT INTO privacy_recovery_events
           (ledger_sequence, event_id, schema_version, event_type, subject_ref, resource_ref, occurred_at, received_at)
         VALUES ($1, $2, 1, 'gift_address_draft_consent_withdrawn', $3, $4, $5, $5)`,
        [eventSequence, eventId, 'a'.repeat(64), 'b'.repeat(64), occurredAt]
      );
    }

    await client.query("SELECT set_config('app.privacy_recovery_replay_event_id', $1, true)", [replayEventId]);
    await client.query("SELECT set_config('app.privacy_recovery_replay_subject_user_id', $1, true)", [recipientId]);
    await client.query("SELECT set_config('app.privacy_recovery_replay_resource_id', $1, true)", [replayOrderId]);
    const replayWithdrawal = await client.query(
      `INSERT INTO gift_address_draft_consent_events
         (order_id, recipient_user_id, consent_version, action, actor_user_id)
       VALUES ($1, $2, 1, 'withdrawn', NULL)
       RETURNING id`,
      [replayOrderId, recipientId]
    );
    const replayIntent = await client.query(
      'SELECT 1 FROM privacy_recovery_ledger_intents WHERE consent_event_id = $1',
      [replayWithdrawal.rows[0].id]
    );
    assert.equal(replayIntent.rowCount, 0,
      'an imported, exactly mapped replay withdrawal must not create a duplicate Ledger intent');

    await client.query('SAVEPOINT wrong_replay_context');
    await client.query("SELECT set_config('app.privacy_recovery_replay_event_id', $1, true)", [invalidEventId]);
    await client.query("SELECT set_config('app.privacy_recovery_replay_subject_user_id', $1, true)", [recipientId]);
    await client.query("SELECT set_config('app.privacy_recovery_replay_resource_id', $1, true)", [replayOrderId]);
    await assert.rejects(
      client.query(
        `INSERT INTO gift_address_draft_consent_events
           (order_id, recipient_user_id, consent_version, action, actor_user_id)
         VALUES ($1, $2, 1, 'withdrawn', NULL)`,
        [invalidOrderId, recipientId]
      ),
      error => error.code === '23514',
      'a replay event cannot suppress the intent for a different order'
    );
    await client.query('ROLLBACK TO SAVEPOINT wrong_replay_context');
    await client.query('RELEASE SAVEPOINT wrong_replay_context');

    await client.query("SELECT set_config('app.privacy_recovery_replay_event_id', '', true)");
    await client.query("SELECT set_config('app.privacy_recovery_replay_subject_user_id', '', true)");
    await client.query("SELECT set_config('app.privacy_recovery_replay_resource_id', '', true)");
    // A granted consent must be revoked even if no encrypted draft was ever uploaded.
    const noPayloadDraft = await client.query(
      'SELECT order_id FROM gift_address_drafts WHERE order_id = $1',
      [safetyOrderId]
    );
    assert.equal(noPayloadDraft.rowCount, 0);
    await client.query(
      `UPDATE gift_delivery_orders
          SET status = 'cancelled', consent_withdrawn_at = NOW()
        WHERE id = $1`,
      [safetyOrderId]
    );
    const safetyConsent = await client.query(
      `SELECT action, actor_user_id
         FROM gift_address_draft_consent_events
        WHERE order_id = $1
        ORDER BY id DESC LIMIT 1`,
      [safetyOrderId]
    );
    assert.equal(safetyConsent.rows[0].action, 'withdrawn');
    assert.equal(safetyConsent.rows[0].actor_user_id, null);
    const safetyIntent = await client.query(
      'SELECT event_type, subject_user_id, resource_id FROM privacy_recovery_ledger_intents WHERE resource_id = $1',
      [safetyOrderId]
    );
    assert.equal(safetyIntent.rowCount, 1);
    assert.equal(safetyIntent.rows[0].event_type, 'gift_address_draft_consent_withdrawn');
    assert.equal(safetyIntent.rows[0].subject_user_id, recipientId);
    assert.equal(safetyIntent.rows[0].resource_id, safetyOrderId);

    const automaticWithdrawal = await client.query(
      `INSERT INTO gift_address_draft_consent_events
         (order_id, recipient_user_id, consent_version, action, actor_user_id)
       VALUES ($1, $2, 1, 'withdrawn', NULL)
       RETURNING id`,
      [automaticOrderId, recipientId]
    );
    const automaticIntent = await client.query(
      'SELECT event_type, subject_user_id, resource_id FROM privacy_recovery_ledger_intents WHERE consent_event_id = $1',
      [automaticWithdrawal.rows[0].id]
    );
    assert.equal(automaticIntent.rowCount, 1);
    assert.equal(automaticIntent.rows[0].event_type, 'gift_address_draft_consent_withdrawn');
    assert.equal(automaticIntent.rows[0].subject_user_id, recipientId);
    assert.equal(automaticIntent.rows[0].resource_id, automaticOrderId);
    await client.query('ROLLBACK');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.query('SELECT pg_advisory_unlock(434236)').catch(() => {});
    client.release();
    await pool.end();
  }
});


test('gift-order withdrawal replay context suppresses only its nested draft-withdrawal intent', {
  skip: !process.env.DATABASE_URL,
  timeout: 15_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const client = await pool.connect();
  await client.query('SELECT pg_advisory_lock(434236)');
  const senderId = randomUUID();
  const recipientId = randomUUID();
  const matchId = randomUUID();
  const orderId = randomUUID();
  const eventId = randomUUID();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO users (id, email, role, status, email_verified_at)
       VALUES ($1, $2, 'member', 'active', NOW()), ($3, $4, 'member', 'active', NOW())`,
      [senderId, `gift-order-replay-sender-${senderId}@example.invalid`,
        recipientId, `gift-order-replay-recipient-${recipientId}@example.invalid`]
    );
    await client.query(
      `INSERT INTO matches (id, user_a_id, user_b_id, status, created_at)
       VALUES ($1, LEAST($2::uuid, $3::uuid), GREATEST($2::uuid, $3::uuid), 'active', NOW())`,
      [matchId, senderId, recipientId]
    );
    await client.query(
      `INSERT INTO gift_delivery_orders
         (id, match_id, sender_id, recipient_id, product_name_snapshot, product_category,
          total_minor_units, currency, idempotency_key, status, payment_status,
          recipient_consent_at, recipient_consent_version)
       VALUES ($1, $2, $3, $4, 'Replay nested withdrawal', 'chocolate',
               1000, 'GEL', $5, 'recipient_accepted', 'not_started', NOW(), 1)`,
      [orderId, matchId, senderId, recipientId, 'gift-order-replay-' + orderId]
    );
    await client.query(
      `INSERT INTO gift_address_draft_consent_events
         (order_id, recipient_user_id, consent_version, action, actor_user_id)
       VALUES ($1, $2, 1, 'granted', $2)`,
      [orderId, recipientId]
    );
    await client.query(
      `INSERT INTO gift_address_drafts
         (order_id, recipient_user_id, key_version, nonce, auth_tag, ciphertext, expires_at)
       VALUES ($1, $2, 'draft-v1', $3, $4, $5, NOW() + INTERVAL '1 hour')`,
      [orderId, recipientId, Buffer.alloc(12, 31), Buffer.alloc(16, 32), Buffer.from('encrypted-draft')]
    );
    await client.query(
      `INSERT INTO privacy_recovery_events
         (ledger_sequence, event_id, schema_version, event_type, subject_ref, resource_ref, occurred_at, received_at)
       VALUES ((SELECT COALESCE(MAX(ledger_sequence), 0) + 1 FROM privacy_recovery_events),
               $1, 1, 'gift_order_consent_withdrawn', repeat('a', 64), repeat('b', 64), NOW(), NOW())`,
      [eventId]
    );
    await client.query(
      `SELECT
         set_config('app.privacy_recovery_replay_event_id', $1, true),
         set_config('app.privacy_recovery_replay_subject_user_id', $2, true),
         set_config('app.privacy_recovery_replay_resource_id', $3, true)`,
      [eventId, recipientId, orderId]
    );
    await client.query(
      `UPDATE gift_delivery_orders
          SET status = 'cancelled', consent_withdrawn_at = NOW()
        WHERE id = $1`,
      [orderId]
    );
    const consent = await client.query(
      'SELECT action, actor_user_id FROM gift_address_draft_consent_events WHERE order_id = $1 ORDER BY id DESC LIMIT 1',
      [orderId]
    );
    assert.equal(consent.rows[0].action, 'withdrawn');
    assert.equal(consent.rows[0].actor_user_id, null);
    const draft = await client.query('SELECT order_id FROM gift_address_drafts WHERE order_id = $1', [orderId]);
    assert.equal(draft.rowCount, 0, 'order replay must delete temporary encrypted address material');
    const intent = await client.query(
      'SELECT event_type FROM privacy_recovery_ledger_intents WHERE resource_id = $1',
      [orderId]
    );
    assert.equal(intent.rowCount, 0,
      'the enclosing gift-order Ledger event already covers the nested draft withdrawal');
    await client.query('ROLLBACK');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.query('SELECT pg_advisory_unlock(434236)').catch(() => {});
    client.release();
    await pool.end();
  }
});


test('account and match safety transitions revoke draft consent even without ciphertext', {
  skip: !process.env.DATABASE_URL,
  timeout: 15_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const client = await pool.connect();
  await client.query('SELECT pg_advisory_lock(434236)');
  const accountSenderId = randomUUID();
  const accountRecipientId = randomUUID();
  const accountMatchId = randomUUID();
  const accountOrderId = randomUUID();
  const matchSenderId = randomUUID();
  const matchRecipientId = randomUUID();
  const matchId = randomUUID();
  const matchOrderId = randomUUID();
  const scopeSenderId = randomUUID();
  const scopeRecipientId = randomUUID();
  const scopeMatchId = randomUUID();
  const scopeOrderId = randomUUID();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO users (id, email, role, status, email_verified_at)
       VALUES ($1, $2, 'member', 'active', NOW()),
              ($3, $4, 'member', 'active', NOW()),
              ($5, $6, 'member', 'active', NOW()),
              ($7, $8, 'member', 'active', NOW()),
              ($9, $10, 'member', 'active', NOW()),
              ($11, $12, 'member', 'active', NOW())`,
      [
        accountSenderId, `account-sender-${accountSenderId}@example.invalid`,
        accountRecipientId, `account-recipient-${accountRecipientId}@example.invalid`,
        matchSenderId, `match-sender-${matchSenderId}@example.invalid`,
        matchRecipientId, `match-recipient-${matchRecipientId}@example.invalid`,
        scopeSenderId, `scope-sender-${scopeSenderId}@example.invalid`,
        scopeRecipientId, `scope-recipient-${scopeRecipientId}@example.invalid`
      ]
    );
    await client.query(
      `INSERT INTO matches (id, user_a_id, user_b_id, status, created_at)
       VALUES
         ($1, LEAST($2::uuid, $3::uuid), GREATEST($2::uuid, $3::uuid), 'active', NOW()),
         ($4, LEAST($5::uuid, $6::uuid), GREATEST($5::uuid, $6::uuid), 'active', NOW()),
         ($7, LEAST($8::uuid, $9::uuid), GREATEST($8::uuid, $9::uuid), 'active', NOW())`,
      [accountMatchId, accountSenderId, accountRecipientId, matchId, matchSenderId, matchRecipientId, scopeMatchId, scopeSenderId, scopeRecipientId]
    );
    for (const [orderId, parentMatchId, senderId, recipientId] of [
      [accountOrderId, accountMatchId, accountSenderId, accountRecipientId],
      [matchOrderId, matchId, matchSenderId, matchRecipientId],
      [scopeOrderId, scopeMatchId, scopeSenderId, scopeRecipientId]
    ]) {
      await client.query(
        `INSERT INTO gift_delivery_orders
           (id, match_id, sender_id, recipient_id, product_name_snapshot, product_category,
            total_minor_units, currency, idempotency_key, status, payment_status,
            recipient_consent_at, recipient_consent_version)
         VALUES ($1, $2, $3, $4, 'Safety consent test', 'chocolate',
                 1000, 'GEL', $5, 'recipient_accepted', 'not_started', NOW(), 1)`,
        [orderId, parentMatchId, senderId, recipientId, 'safety-consent-' + orderId]
      );
      await client.query(
        `INSERT INTO gift_address_draft_consent_events
           (order_id, recipient_user_id, consent_version, action, actor_user_id)
         VALUES ($1, $2, 1, 'granted', $2)`,
        [orderId, recipientId]
      );
    }

    await client.query(
      "UPDATE users SET status = 'suspended' WHERE id = $1",
      [accountRecipientId]
    );
    const accountConsent = await client.query(
      `SELECT action FROM gift_address_draft_consent_events
        WHERE order_id = $1 ORDER BY id DESC LIMIT 1`,
      [accountOrderId]
    );
    assert.equal(accountConsent.rows[0].action, 'withdrawn');
    const accountIntent = await client.query(
      'SELECT event_type FROM privacy_recovery_ledger_intents WHERE resource_id = $1',
      [accountOrderId]
    );
    assert.equal(accountIntent.rowCount, 1);

    await client.query(
      "UPDATE matches SET status = 'closed' WHERE id = $1",
      [matchId]
    );
    const matchConsent = await client.query(
      `SELECT action FROM gift_address_draft_consent_events
        WHERE order_id = $1 ORDER BY id DESC LIMIT 1`,
      [matchOrderId]
    );
    assert.equal(matchConsent.rows[0].action, 'withdrawn');
    const matchIntent = await client.query(
      'SELECT event_type FROM privacy_recovery_ledger_intents WHERE resource_id = $1',
      [matchOrderId]
    );
    assert.equal(matchIntent.rowCount, 1);

    // The shared pair-safety helper used by block/report also revokes consent without a payload.
    await client.query(
      'SELECT purge_gift_address_drafts_for_safety_scope($1, $2)',
      [scopeSenderId, scopeRecipientId]
    );
    const scopedConsent = await client.query(
      `SELECT action FROM gift_address_draft_consent_events
        WHERE order_id = $1 ORDER BY id DESC LIMIT 1`,
      [scopeOrderId]
    );
    assert.equal(scopedConsent.rows[0].action, 'withdrawn');
    const scopedIntent = await client.query(
      'SELECT event_type FROM privacy_recovery_ledger_intents WHERE resource_id = $1',
      [scopeOrderId]
    );
    assert.equal(scopedIntent.rowCount, 1);
    await client.query('ROLLBACK');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.query('SELECT pg_advisory_unlock(434236)').catch(() => {});
    client.release();
    await pool.end();
  }
});


test('safety cleanup locks an order before a concurrent draft insert can commit', {
  skip: !process.env.DATABASE_URL,
  timeout: 15_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  const cleanupClient = await pool.connect();
  const insertClient = await pool.connect();
  await cleanupClient.query('SELECT pg_advisory_lock(434236)');
  const senderId = randomUUID();
  const recipientId = randomUUID();
  const matchId = randomUUID();
  const orderId = randomUUID();
  try {
    await cleanupClient.query('BEGIN');
    await cleanupClient.query(
      `INSERT INTO users (id, email, role, status, email_verified_at)
       VALUES ($1, $2, 'member', 'active', NOW()), ($3, $4, 'member', 'active', NOW())`,
      [senderId, `race-sender-${senderId}@example.invalid`,
        recipientId, `race-recipient-${recipientId}@example.invalid`]
    );
    await cleanupClient.query(
      `INSERT INTO matches (id, user_a_id, user_b_id, status, created_at)
       VALUES ($1, LEAST($2::uuid, $3::uuid), GREATEST($2::uuid, $3::uuid), 'active', NOW())`,
      [matchId, senderId, recipientId]
    );
    await cleanupClient.query(
      `INSERT INTO gift_delivery_orders
         (id, match_id, sender_id, recipient_id, product_name_snapshot, product_category,
          total_minor_units, currency, idempotency_key, status, payment_status,
          recipient_consent_at, recipient_consent_version)
       VALUES ($1, $2, $3, $4, 'Safety lock race', 'chocolate',
               1000, 'GEL', $5, 'recipient_accepted', 'not_started', NOW(), 1)`,
      [orderId, matchId, senderId, recipientId, 'safety-lock-race-' + orderId]
    );
    await cleanupClient.query(
      `INSERT INTO gift_address_draft_consent_events
         (order_id, recipient_user_id, consent_version, action, actor_user_id)
       VALUES ($1, $2, 1, 'granted', $2)`,
      [orderId, recipientId]
    );
    await cleanupClient.query('COMMIT');

    const insertPid = (await insertClient.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await cleanupClient.query('BEGIN');
    await cleanupClient.query(
      'SELECT purge_gift_address_drafts_for_safety_scope($1, $2)',
      [senderId, recipientId]
    );

    await insertClient.query('BEGIN');
    let insertSettled = false;
    const insertPromise = insertClient.query(
      `INSERT INTO gift_address_drafts
         (order_id, recipient_user_id, key_version, nonce, auth_tag, ciphertext, expires_at)
       VALUES ($1, $2, 'draft-v1', $3, $4, $5, NOW() + INTERVAL '1 hour')`,
      [orderId, recipientId, Buffer.alloc(12, 41), Buffer.alloc(16, 42), Buffer.from('encrypted-draft')]
    ).then(
      () => ({ error: null }),
      error => ({ error })
    ).finally(() => { insertSettled = true; });

    let blockedByOrderLock = false;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const activity = await cleanupClient.query(
        'SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1',
        [insertPid]
      );
      if (activity.rows[0]?.wait_event_type === 'Lock') {
        blockedByOrderLock = true;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(blockedByOrderLock, true, 'draft insert must wait for the safety cleanup order lock');
    assert.equal(insertSettled, false, 'draft insert must not commit while cleanup holds the order lock');

    await cleanupClient.query('COMMIT');
    const insertResult = await insertPromise;
    assert.equal(insertResult.error?.code, '23514');
    assert.match(insertResult.error?.message || '', /gift address draft is not authorized/);
    await insertClient.query('ROLLBACK');
    const draft = await cleanupClient.query(
      'SELECT order_id FROM gift_address_drafts WHERE order_id = $1',
      [orderId]
    );
    assert.equal(draft.rowCount, 0);
    const consent = await cleanupClient.query(
      'SELECT action FROM gift_address_draft_consent_events WHERE order_id = $1 ORDER BY id DESC LIMIT 1',
      [orderId]
    );
    assert.equal(consent.rows[0].action, 'withdrawn');
  } catch (error) {
    await cleanupClient.query('ROLLBACK').catch(() => {});
    await insertClient.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await cleanupClient.query('SELECT pg_advisory_unlock(434236)').catch(() => {});
    insertClient.release();
    cleanupClient.release();
    await pool.end();
  }
});
