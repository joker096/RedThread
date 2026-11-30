import { GIFT_ADDRESS_DRAFT_CONSENT_VERSION } from './giftAddressDraft.js';
import { withPooledTransaction } from './withPooledTransaction.js';

export const DEFAULT_GIFT_ADDRESS_DRAFT_PURGE_BATCH_SIZE = 100;
export function normalizeGiftAddressDraftPurgeBatchSize(value = DEFAULT_GIFT_ADDRESS_DRAFT_PURGE_BATCH_SIZE) {
  const size = Number(value);
  if (!Number.isInteger(size) || size < 1 || size > 1000) throw new RangeError('gift address draft purge batch size invalid');
  return size;
}

/** Deletes expired ciphertext rows only after appending their consent-expiry events in the same transaction. */
export async function purgeExpiredGiftAddressDrafts(pool, {
  batchSize = DEFAULT_GIFT_ADDRESS_DRAFT_PURGE_BATCH_SIZE
} = {}) {
  const limit = normalizeGiftAddressDraftPurgeBatchSize(batchSize);
  return withPooledTransaction(pool, async client => {
    const due = await client.query(
      `WITH candidates AS MATERIALIZED (
         SELECT order_id, recipient_user_id
           FROM gift_address_drafts
          WHERE expires_at <= statement_timestamp()
          ORDER BY expires_at, order_id
          LIMIT $1
       )
       SELECT candidates.order_id, candidates.recipient_user_id
         FROM candidates
         JOIN gift_delivery_orders o ON o.id = candidates.order_id
        ORDER BY o.id
        FOR UPDATE OF o SKIP LOCKED`,
      [limit]
    );

    for (const draft of due.rows) {
      const consent = await client.query(
        `SELECT action, consent_version
           FROM gift_address_draft_consent_events
          WHERE order_id = $1 AND recipient_user_id = $2
          ORDER BY id DESC LIMIT 1`,
        [draft.order_id, draft.recipient_user_id]
      );
      const latest = consent.rows[0];
      if (!latest) throw new Error('gift_address_draft_consent_missing');
      if (latest.action === 'granted') {
        await client.query(
          `INSERT INTO gift_address_draft_consent_events
             (order_id, recipient_user_id, consent_version, action, actor_user_id)
           VALUES ($1, $2, $3, 'expired', NULL)`,
          [draft.order_id, draft.recipient_user_id,
            Number(latest.consent_version) || GIFT_ADDRESS_DRAFT_CONSENT_VERSION]
        );
      } else if (!['withdrawn', 'expired'].includes(latest.action)) {
        throw new Error('gift_address_draft_consent_state_conflict');
      }
    }

    const deleted = due.rows.length
      ? await client.query(
          'DELETE FROM gift_address_drafts WHERE order_id = ANY($1::uuid[]) RETURNING order_id',
          [due.rows.map(draft => draft.order_id)]
        )
      : { rowCount: 0 };
    return { purged: Number(deleted.rowCount || 0) };
  });
}
