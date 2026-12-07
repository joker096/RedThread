-- Bind the replay-only withdrawal exemption to the exact validated
-- recipient/order mapping. A caller-set event UUID alone must never suppress
-- automatic Ledger staging for an unrelated consent transition.
CREATE OR REPLACE FUNCTION enqueue_automatic_gift_draft_withdrawal_ledger_intent()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $automatic_gift_draft_withdrawal$
DECLARE
  replay_event_id TEXT;
  replay_subject_user_id TEXT;
  replay_resource_id TEXT;
BEGIN
  IF NEW.action = 'withdrawn' AND NEW.actor_user_id IS NULL THEN
    replay_event_id := NULLIF(current_setting('app.privacy_recovery_replay_event_id', true), '');
    IF replay_event_id IS NOT NULL THEN
      replay_subject_user_id := NULLIF(current_setting('app.privacy_recovery_replay_subject_user_id', true), '');
      replay_resource_id := NULLIF(current_setting('app.privacy_recovery_replay_resource_id', true), '');
      IF replay_event_id !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'
         OR replay_subject_user_id IS DISTINCT FROM NEW.recipient_user_id::text
         OR replay_resource_id IS DISTINCT FROM NEW.order_id::text
         OR NOT EXISTS (
           SELECT 1
             FROM public.privacy_recovery_events
            WHERE event_id = replay_event_id::uuid
              AND event_type IN ('gift_address_draft_consent_withdrawn', 'gift_order_consent_withdrawn')
         ) THEN
        RAISE EXCEPTION 'privacy recovery replay withdrawal context is invalid'
          USING ERRCODE = '23514';
      END IF;
      -- The imported event already exists in the off-host Ledger. Its
      -- validated local mapping must match this exact consent event or the
      -- enclosing gift-order withdrawal that atomically caused it.
      RETURN NEW;
    END IF;

    INSERT INTO public.privacy_recovery_ledger_intents
      (consent_event_id, event_type, subject_user_id, resource_id, occurred_at)
    VALUES (
      NEW.id,
      'gift_address_draft_consent_withdrawn',
      NEW.recipient_user_id,
      NEW.order_id,
      NEW.created_at
    )
    ON CONFLICT (consent_event_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$automatic_gift_draft_withdrawal$;

COMMENT ON FUNCTION enqueue_automatic_gift_draft_withdrawal_ledger_intent() IS
  'Stages automatic system withdrawals transactionally; replay suppression requires an imported event plus exact recipient and order context.';
