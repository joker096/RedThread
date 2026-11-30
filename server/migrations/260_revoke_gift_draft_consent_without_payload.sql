-- Consent to temporary address processing is independent of whether a ciphertext
-- row currently exists. All order/account/match/block/report/high-risk safety
-- transitions must revoke every currently granted consent and stage a Ledger
-- intent even when the recipient has not uploaded a draft yet.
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

  DELETE FROM gift_address_drafts
   WHERE order_id = ANY(COALESCE(p_order_ids, ARRAY[]::UUID[]));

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
END;
$draft_scope_revoke$;

COMMENT ON FUNCTION revoke_gift_address_draft_consents_for_orders(UUID[]) IS
  'Deletes temporary encrypted address drafts and revokes every currently granted draft-processing consent for the supplied orders, regardless of whether a draft row exists.';

CREATE OR REPLACE FUNCTION purge_gift_address_draft_on_order_safety_transition()
RETURNS trigger LANGUAGE plpgsql AS $draft_order_cleanup$
BEGIN
  IF (NEW.status IS DISTINCT FROM OLD.status OR
      NEW.consent_withdrawn_at IS DISTINCT FROM OLD.consent_withdrawn_at)
     AND (NEW.status <> 'recipient_accepted' OR NEW.consent_withdrawn_at IS NOT NULL) THEN
    PERFORM revoke_gift_address_draft_consents_for_orders(ARRAY[NEW.id]);
  END IF;
  RETURN NEW;
END;
$draft_order_cleanup$;

COMMENT ON FUNCTION purge_gift_address_draft_on_order_safety_transition() IS
  'Deletes any temporary encrypted address draft and revokes every currently granted draft-processing consent on order safety transitions, even when no draft row exists. System withdrawals are staged for the Privacy Ledger by the consent-event trigger.';

CREATE OR REPLACE FUNCTION purge_inactive_account_gift_address_drafts()
RETURNS trigger LANGUAGE plpgsql AS $draft_account_cleanup$
DECLARE
  affected_order_ids UUID[];
BEGIN
  IF NEW.status <> 'active' AND OLD.status = 'active' THEN
    SELECT COALESCE(array_agg(id), ARRAY[]::UUID[])
      INTO affected_order_ids
      FROM gift_delivery_orders
     WHERE sender_id = NEW.id OR recipient_id = NEW.id;
    PERFORM revoke_gift_address_draft_consents_for_orders(affected_order_ids);
  END IF;
  RETURN NEW;
END;
$draft_account_cleanup$;

CREATE OR REPLACE FUNCTION purge_gift_address_drafts_on_match_safety_transition()
RETURNS trigger LANGUAGE plpgsql AS $draft_match_cleanup$
DECLARE
  affected_order_ids UUID[];
BEGIN
  IF NEW.status <> 'active' AND OLD.status = 'active' THEN
    SELECT COALESCE(array_agg(id), ARRAY[]::UUID[])
      INTO affected_order_ids
      FROM gift_delivery_orders
     WHERE match_id = NEW.id;
    PERFORM revoke_gift_address_draft_consents_for_orders(affected_order_ids);
  END IF;
  RETURN NEW;
END;
$draft_match_cleanup$;

CREATE OR REPLACE FUNCTION purge_gift_address_drafts_for_safety_scope(
  p_user_id UUID,
  p_other_user_id UUID DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql AS $draft_safety_scope$
DECLARE
  affected_order_ids UUID[];
BEGIN
  IF p_other_user_id IS NULL THEN
    SELECT COALESCE(array_agg(id), ARRAY[]::UUID[])
      INTO affected_order_ids
      FROM gift_delivery_orders
     WHERE sender_id = p_user_id OR recipient_id = p_user_id;
  ELSE
    SELECT COALESCE(array_agg(id), ARRAY[]::UUID[])
      INTO affected_order_ids
      FROM gift_delivery_orders
     WHERE (sender_id = p_user_id AND recipient_id = p_other_user_id)
        OR (sender_id = p_other_user_id AND recipient_id = p_user_id);
  END IF;
  PERFORM revoke_gift_address_draft_consents_for_orders(affected_order_ids);
END;
$draft_safety_scope$;

COMMENT ON FUNCTION purge_gift_address_drafts_for_safety_scope(UUID, UUID) IS
  'Physically deletes temporary address ciphertext and revokes every active draft-processing consent for a blocked/reported pair or high-risk account, including orders with no current draft payload.';
