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
  DECLARE
    affected_order_ids UUID[];
  BEGIN
    SELECT COALESCE(array_agg(o.id ORDER BY o.id), ARRAY[]::UUID[])
      INTO affected_order_ids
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
       );

    -- The shared helper takes stable order-row locks before deleting payloads
    -- and revoking active consent, including orders with no current draft row.
    PERFORM revoke_gift_address_draft_consents_for_orders(affected_order_ids);
  END;
END;
$draft_safety_scope$;

COMMENT ON FUNCTION purge_gift_address_drafts_for_safety_scope(UUID, UUID) IS
  'Locks all affected gift orders in stable UUID order before deleting temporary ciphertext and appending withdrawal events. Uses the shared no-payload-safe consent revocation helper so block/report/high-risk transitions cannot leave a stale grant.';
