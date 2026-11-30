-- A direct DELETE must not silently leave a granted temporary-address consent
-- behind. Every payload deletion is preceded in the same transaction by a
-- versioned withdrawal or expiry event, which also stages its Ledger intent.
CREATE OR REPLACE FUNCTION revoke_gift_address_draft_consents_for_orders(p_order_ids UUID[])
RETURNS void LANGUAGE plpgsql AS $draft_scope_revoke$
DECLARE
  active_consent RECORD;
BEGIN
  -- Match the row lock taken by the draft INSERT scope guard. Stable order
  -- prevents overlapping multi-order safety transitions from deadlocking.
  PERFORM o.id
    FROM gift_delivery_orders o
   WHERE o.id = ANY(COALESCE(p_order_ids, ARRAY[]::UUID[]))
   ORDER BY o.id
   FOR UPDATE OF o;

  -- Record every active withdrawal before deleting ciphertext. The DELETE
  -- guard below rejects any path that tries to erase a still-granted draft.
  FOR active_consent IN
    SELECT latest.order_id, latest.recipient_user_id, latest.consent_version
      FROM (
        SELECT DISTINCT ON (recipient_user_id, order_id)
               recipient_user_id, order_id, consent_version, action
          FROM gift_address_draft_consent_events
         WHERE order_id = ANY(COALESCE(p_order_ids, ARRAY[]::UUID[]))
         ORDER BY recipient_user_id, order_id, id DESC
      ) AS latest
     WHERE latest.action = 'granted'
  LOOP
    INSERT INTO gift_address_draft_consent_events
      (order_id, recipient_user_id, consent_version, action, actor_user_id)
    VALUES (
      active_consent.order_id,
      active_consent.recipient_user_id,
      active_consent.consent_version,
      'withdrawn',
      NULL
    );
  END LOOP;

  DELETE FROM gift_address_drafts
   WHERE order_id = ANY(COALESCE(p_order_ids, ARRAY[]::UUID[]));
END;
$draft_scope_revoke$;

CREATE OR REPLACE FUNCTION require_gift_address_draft_terminal_consent_before_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $draft_delete_consent_guard$
DECLARE
  latest_action TEXT;
BEGIN
  SELECT action
    INTO latest_action
    FROM gift_address_draft_consent_events
   WHERE order_id = OLD.order_id
     AND recipient_user_id = OLD.recipient_user_id
   ORDER BY id DESC
   LIMIT 1;

  IF latest_action IS NULL OR latest_action NOT IN ('withdrawn', 'expired') THEN
    RAISE EXCEPTION 'gift address draft deletion requires a recorded withdrawal or expiry event'
      USING ERRCODE = '23514',
            CONSTRAINT = 'gift_address_draft_delete_requires_terminal_consent';
  END IF;
  RETURN OLD;
END;
$draft_delete_consent_guard$;

DROP TRIGGER IF EXISTS gift_address_drafts_require_terminal_consent
  ON gift_address_drafts;
CREATE TRIGGER gift_address_drafts_require_terminal_consent
  BEFORE DELETE ON gift_address_drafts
  FOR EACH ROW EXECUTE FUNCTION require_gift_address_draft_terminal_consent_before_delete();

COMMENT ON FUNCTION require_gift_address_draft_terminal_consent_before_delete() IS
  'Rejects deletion of encrypted temporary gift-address payloads while the latest recipient consent is still granted; withdrawal/expiry evidence and Ledger intent must be staged first in the same transaction.';
