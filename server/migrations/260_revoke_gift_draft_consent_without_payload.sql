-- Revoke active temporary gift-address consent on every order safety transition,
-- even when no encrypted draft row currently exists. Consent is independent of
-- whether the recipient has uploaded the temporary payload yet.
CREATE OR REPLACE FUNCTION purge_gift_address_draft_on_order_safety_transition()
RETURNS trigger LANGUAGE plpgsql AS $draft_order_cleanup$
DECLARE
  active_consent RECORD;
BEGIN
  IF (NEW.status IS DISTINCT FROM OLD.status OR
      NEW.consent_withdrawn_at IS DISTINCT FROM OLD.consent_withdrawn_at)
     AND (NEW.status <> 'recipient_accepted' OR NEW.consent_withdrawn_at IS NOT NULL) THEN
    -- Physical ciphertext deletion is unconditional; an absent payload must
    -- not leave an already-granted processing consent active.
    DELETE FROM gift_address_drafts
     WHERE order_id = NEW.id;

    FOR active_consent IN
      SELECT latest.recipient_user_id, latest.consent_version
        FROM (
          SELECT DISTINCT ON (recipient_user_id)
                 recipient_user_id, consent_version, action
            FROM gift_address_draft_consent_events
           WHERE order_id = NEW.id
           ORDER BY recipient_user_id, id DESC
        ) AS latest
       WHERE latest.action = 'granted'
    LOOP
      INSERT INTO gift_address_draft_consent_events
        (order_id, recipient_user_id, consent_version, action, actor_user_id)
      VALUES (
        NEW.id,
        active_consent.recipient_user_id,
        active_consent.consent_version,
        'withdrawn',
        NULL
      );
    END LOOP;
  END IF;
  RETURN NEW;
END;
$draft_order_cleanup$;

COMMENT ON FUNCTION purge_gift_address_draft_on_order_safety_transition() IS
  'Deletes any temporary encrypted address draft and revokes every currently granted draft-processing consent on order safety transitions, even when no draft row exists. System withdrawals are staged for the Privacy Ledger by the consent-event trigger.';
