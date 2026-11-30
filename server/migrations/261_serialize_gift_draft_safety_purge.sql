-- Serialize account/match/block/report/screening safety cleanup with a
-- concurrent temporary-address draft insert. The draft INSERT trigger locks
-- its gift_delivery_orders row FOR UPDATE before validating account, match,
-- block/report and screening state. Safety transitions must acquire the same
-- order-row locks before deleting drafts, otherwise a concurrent uncommitted
-- INSERT is invisible to DELETE and can commit after the safety trigger.
CREATE OR REPLACE FUNCTION purge_gift_address_drafts_for_safety_scope(
  p_user_id UUID,
  p_other_user_id UUID DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql AS $draft_safety_scope$
BEGIN
  -- Use the same row lock that enforce_gift_address_draft_scope() takes.
  -- Stable ordering prevents two overlapping account/pair safety transitions
  -- from deadlocking while they purge several orders.
  PERFORM o.id
    FROM gift_delivery_orders o
   WHERE
     (
       p_other_user_id IS NULL
       AND (o.sender_id = p_user_id OR o.recipient_id = p_user_id)
     )
     OR
     (
       p_other_user_id IS NOT NULL
       AND (
         (o.sender_id = p_user_id AND o.recipient_id = p_other_user_id)
         OR (o.sender_id = p_other_user_id AND o.recipient_id = p_user_id)
       )
     )
   ORDER BY o.id
   FOR UPDATE OF o;

  WITH removed AS (
    DELETE FROM gift_address_drafts d
     USING gift_delivery_orders o
     WHERE d.order_id = o.id
       AND (
         (p_other_user_id IS NULL AND (o.sender_id = p_user_id OR o.recipient_id = p_user_id))
         OR
         (p_other_user_id IS NOT NULL AND (
           (o.sender_id = p_user_id AND o.recipient_id = p_other_user_id)
           OR (o.sender_id = p_other_user_id AND o.recipient_id = p_user_id)
         ))
       )
     RETURNING d.order_id, d.recipient_user_id
  ), revoked AS (
    SELECT r.order_id, r.recipient_user_id, latest.consent_version
      FROM removed r
      JOIN LATERAL (
        SELECT action, consent_version
          FROM gift_address_draft_consent_events
         WHERE order_id = r.order_id
           AND recipient_user_id = r.recipient_user_id
         ORDER BY id DESC LIMIT 1
      ) latest ON latest.action = 'granted'
  )
  INSERT INTO gift_address_draft_consent_events
    (order_id, recipient_user_id, consent_version, action, actor_user_id)
  SELECT order_id, recipient_user_id, consent_version, 'withdrawn', NULL
    FROM revoked;
END;
$draft_safety_scope$;

COMMENT ON FUNCTION purge_gift_address_drafts_for_safety_scope(UUID, UUID) IS
  'Locks all affected gift orders in stable UUID order before deleting temporary ciphertext and appending withdrawal events. Serializes account/match/block/report/screening safety transitions with the draft INSERT scope guard.';
