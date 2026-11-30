import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const { Pool } = pg;

test('deleting either gift-order account revokes delivered address pointer but preserves delivery and payment evidence', {
  skip: !process.env.DATABASE_URL,
  timeout: 10_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  const senderId = randomUUID();
  const recipientId = randomUUID();
  const matchId = randomUUID();
  const orderId = randomUUID();
  const idempotencyKey = 'gift-address-erasure-' + randomUUID();
  try {
    const installed = await client.query(
      `SELECT
         EXISTS (
           SELECT 1 FROM pg_trigger
           WHERE tgname = 'users_revoke_deleted_account_gift_address_refs'
             AND tgrelid = 'users'::regclass
             AND NOT tgisinternal
         ) AS trigger_installed,
         EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'gift_orders_address_required_until_delivery'
             AND conrelid = 'gift_delivery_orders'::regclass
         ) AS delivery_constraint_installed`
    );
    assert.equal(installed.rows[0].trigger_installed, true, 'migration 232 must install the account-erasure trigger');
    assert.equal(installed.rows[0].delivery_constraint_installed, true, 'migration 232 must allow address revocation after delivery');

    await client.query('BEGIN');
    try {
      await client.query(
        'INSERT INTO users (id, email, role, status, email_verified_at) VALUES ($1, $2, \'member\', \'active\', NOW()), ($3, $4, \'member\', \'active\', NOW())',
        [senderId, 'gift-address-sender-' + senderId + '@example.invalid', recipientId, 'gift-address-recipient-' + recipientId + '@example.invalid']
      );
      await client.query(
        'INSERT INTO matches (id, user_a_id, user_b_id, status, created_at) VALUES ($1, LEAST($2::uuid, $3::uuid), GREATEST($2::uuid, $3::uuid), \'active\', NOW())',
        [matchId, senderId, recipientId]
      );
      await client.query(
        `INSERT INTO gift_delivery_orders
           (id, match_id, sender_id, recipient_id, product_name_snapshot, product_category,
            total_minor_units, currency, idempotency_key, status, payment_status,
            recipient_consent_at, recipient_consent_version, address_vault_ref,
            address_verified_at, fulfilment_authorized_at, dispatched_at, delivered_at)
         VALUES
           ($1, $2, $3, $4, 'Address erasure test gift', 'chocolate',
            1500, 'USD', $5, 'delivered', 'captured',
            NOW() - INTERVAL '2 days', 1, 'vault:opaque-test-reference',
            NOW() - INTERVAL '2 days', NOW() - INTERVAL '2 days',
            NOW() - INTERVAL '1 day', NOW() - INTERVAL '12 hours')`,
        [orderId, matchId, senderId, recipientId, idempotencyKey]
      );

      await client.query(`UPDATE users SET status = 'deleted', updated_at = NOW() WHERE id = $1`, [recipientId]);
      const result = await client.query(
        `SELECT status, payment_status, address_vault_ref, recipient_consent_at,
                address_verified_at, fulfilment_authorized_at, dispatched_at, delivered_at
         FROM gift_delivery_orders WHERE id = $1`,
        [orderId]
      );
      assert.equal(result.rowCount, 1);
      assert.equal(result.rows[0].status, 'delivered', 'account erasure must not rewrite completed delivery status');
      assert.equal(result.rows[0].payment_status, 'captured', 'account erasure must not rewrite financial state');
      assert.equal(result.rows[0].address_vault_ref, null, 'the private address pointer must be revoked');
      assert.ok(result.rows[0].recipient_consent_at, 'recipient-consent evidence must remain');
      assert.ok(result.rows[0].address_verified_at, 'address-verification timestamp evidence must remain');
      assert.ok(result.rows[0].fulfilment_authorized_at, 'fulfilment authorization evidence must remain');
      assert.ok(result.rows[0].dispatched_at, 'dispatch evidence must remain');
      assert.ok(result.rows[0].delivered_at, 'delivery evidence must remain');
      await client.query('ROLLBACK');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  } finally {
    client.release();
    await pool.end();
  }
});


test('direct tombstoning fails closed while an in-flight gift still has an address pointer', {
  skip: !process.env.DATABASE_URL,
  timeout: 10_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  const senderId = randomUUID();
  const recipientId = randomUUID();
  const matchId = randomUUID();
  const orderId = randomUUID();
  const idempotencyKey = 'gift-address-inflight-' + randomUUID();
  try {
    await client.query('BEGIN');
    try {
      await client.query(
        'INSERT INTO users (id, email, role, status, email_verified_at) VALUES ($1, $2, \'member\', \'active\', NOW()), ($3, $4, \'member\', \'active\', NOW())',
        [senderId, 'gift-inflight-sender-' + senderId + '@example.invalid', recipientId, 'gift-inflight-recipient-' + recipientId + '@example.invalid']
      );
      await client.query(
        'INSERT INTO matches (id, user_a_id, user_b_id, status, created_at) VALUES ($1, LEAST($2::uuid, $3::uuid), GREATEST($2::uuid, $3::uuid), \'active\', NOW())',
        [matchId, senderId, recipientId]
      );
      await client.query(
        `INSERT INTO gift_delivery_orders
           (id, match_id, sender_id, recipient_id, product_name_snapshot, product_category,
            total_minor_units, currency, idempotency_key, status, recipient_consent_at,
            recipient_consent_version, address_vault_ref, address_verified_at)
         VALUES ($1, $2, $3, $4, 'In-flight address erasure test', 'chocolate',
                 1500, 'USD', $5, 'address_verified', NOW() - INTERVAL '1 hour',
                 1, 'vault:inflight-reference', NOW() - INTERVAL '1 hour')`,
        [orderId, matchId, senderId, recipientId, idempotencyKey]
      );

      await client.query('SAVEPOINT before_rejected_tombstone');
      await assert.rejects(
        client.query(`UPDATE users SET status = 'deleted', updated_at = NOW() WHERE id = $1`, [recipientId]),
        error => error.code === '23514',
        'direct SQL tombstoning must not bypass the gift safety/payment workflow'
      );
      // PostgreSQL marks the transaction aborted after the expected trigger
      // exception; roll back only that statement so we can inspect persisted state.
      await client.query('ROLLBACK TO SAVEPOINT before_rejected_tombstone');
      await client.query('RELEASE SAVEPOINT before_rejected_tombstone');
      const state = await client.query(
        `SELECT u.status AS account_status, o.status AS order_status, o.address_vault_ref
         FROM users u CROSS JOIN gift_delivery_orders o
         WHERE u.id = $1 AND o.id = $2`,
        [recipientId, orderId]
      );
      assert.equal(state.rows[0].account_status, 'active', 'failed tombstoning must roll back');
      assert.equal(state.rows[0].order_status, 'address_verified');
      assert.equal(state.rows[0].address_vault_ref, 'vault:inflight-reference');
      await client.query('ROLLBACK');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  } finally {
    client.release();
    await pool.end();
  }
});


test('gift address consent and vault access audit evidence cannot be rewritten or truncated', {
  skip: !process.env.DATABASE_URL,
  timeout: 15_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  const senderId = randomUUID();
  const recipientId = randomUUID();
  const actorId = randomUUID();
  const matchId = randomUUID();
  const orderId = randomUUID();
  let accessEventId;
  const idempotencyKey = 'gift-audit-immutability-' + randomUUID();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO users (id, email, role, status, email_verified_at)
       VALUES ($1, $2, 'member', 'active', NOW()),
              ($3, $4, 'member', 'active', NOW()),
              ($5, $6, 'member', 'active', NOW())`,
      [
        senderId, `gift-audit-sender-${senderId}@example.invalid`,
        recipientId, `gift-audit-recipient-${recipientId}@example.invalid`,
        actorId, `gift-audit-actor-${actorId}@example.invalid`
      ]
    );
    await client.query(
      `INSERT INTO matches (id, user_a_id, user_b_id, status, created_at)
       VALUES ($1, LEAST($2::uuid, $3::uuid), GREATEST($2::uuid, $3::uuid), 'active', NOW())`,
      [matchId, senderId, recipientId]
    );
    await client.query(
      `INSERT INTO gift_delivery_orders
         (id, match_id, sender_id, recipient_id, product_name_snapshot, product_category,
          total_minor_units, currency, idempotency_key)
       VALUES ($1, $2, $3, $4, 'Audit immutability test gift', 'book', 2500, 'USD', $5)`,
      [orderId, matchId, senderId, recipientId, idempotencyKey]
    );
    await client.query(
      `INSERT INTO gift_address_draft_consent_events
         (order_id, recipient_user_id, consent_version, action, actor_user_id)
       VALUES ($1, $2, 1, 'granted', $2)`,
      [orderId, recipientId]
    );
    const accessEvent = await client.query(
      `INSERT INTO gift_address_vault_access_events (order_id, actor_user_id, action)
       VALUES ($1, $2, 'read_for_recipient')
       RETURNING id`,
      [orderId, actorId]
    );
    accessEventId = accessEvent.rows[0].id;

    const snapshot = await client.query(
      'SELECT actor_user_id, actor_ref FROM gift_address_vault_access_events WHERE id = $1',
      [accessEventId]
    );
    assert.deepEqual(snapshot.rows[0], { actor_user_id: actorId, actor_ref: actorId });

    await client.query('SAVEPOINT reject_access_event_update');
    await assert.rejects(
      client.query(`UPDATE gift_address_vault_access_events SET action = 'revoked' WHERE id = $1`, [accessEventId]),
      error => error.code === '55000'
    );
    await client.query('ROLLBACK TO SAVEPOINT reject_access_event_update');
    await client.query('RELEASE SAVEPOINT reject_access_event_update');

    await client.query('SAVEPOINT reject_access_event_delete');
    await assert.rejects(
      client.query('DELETE FROM gift_address_vault_access_events WHERE id = $1', [accessEventId]),
      error => error.code === '55000'
    );
    await client.query('ROLLBACK TO SAVEPOINT reject_access_event_delete');
    await client.query('RELEASE SAVEPOINT reject_access_event_delete');

    await client.query('SAVEPOINT reject_draft_consent_truncate');
    await assert.rejects(
      client.query('TRUNCATE TABLE gift_address_draft_consent_events'),
      error => error.code === '55000'
    );
    await client.query('ROLLBACK TO SAVEPOINT reject_draft_consent_truncate');
    await client.query('RELEASE SAVEPOINT reject_draft_consent_truncate');

    await client.query('SAVEPOINT reject_vault_access_truncate');
    await assert.rejects(
      client.query('TRUNCATE TABLE gift_address_vault_access_events'),
      error => error.code === '55000'
    );
    await client.query('ROLLBACK TO SAVEPOINT reject_vault_access_truncate');
    await client.query('RELEASE SAVEPOINT reject_vault_access_truncate');

    // Removing a separate audit actor may null only the live FK; the immutable
    // opaque actor snapshot must remain available for provenance.
    await client.query('DELETE FROM users WHERE id = $1', [actorId]);
    const retained = await client.query(
      'SELECT actor_user_id, actor_ref FROM gift_address_vault_access_events WHERE id = $1',
      [accessEventId]
    );
    assert.deepEqual(retained.rows[0], { actor_user_id: null, actor_ref: actorId });

    const counts = await client.query(
      `SELECT
         (SELECT COUNT(*)::int FROM gift_address_draft_consent_events WHERE order_id = $1) AS consent_events,
         (SELECT COUNT(*)::int FROM gift_address_vault_access_events WHERE id = $2) AS access_events`,
      [orderId, accessEventId]
    );
    assert.deepEqual(counts.rows[0], { consent_events: 1, access_events: 1 });
    await client.query('ROLLBACK');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
});
