-- Persist automatic gift-address consent withdrawals in the same transaction as
-- the domain transition. Explicit recipient withdrawals remain ACK-gated by the
-- application; this queue covers system/safety-triggered withdrawals only.
CREATE TABLE IF NOT EXISTS privacy_recovery_ledger_intents (
  event_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  consent_event_id BIGINT NOT NULL UNIQUE,
  event_type TEXT NOT NULL CHECK (event_type = 'gift_address_draft_consent_withdrawn'),
  subject_user_id UUID NOT NULL,
  resource_id UUID NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp()
);

REVOKE ALL ON TABLE privacy_recovery_ledger_intents FROM PUBLIC;

CREATE INDEX IF NOT EXISTS privacy_recovery_ledger_intents_pending_idx
  ON privacy_recovery_ledger_intents (created_at, event_id);

COMMENT ON TABLE privacy_recovery_ledger_intents IS
  'Short-lived transactional staging for automatic privacy withdrawals. Raw UUID references remain inside PostgreSQL until the worker HMAC-pseudonymizes them into the immutable Ledger outbox; rows are deleted atomically with outbox insertion.';

CREATE OR REPLACE FUNCTION enqueue_automatic_gift_draft_withdrawal_ledger_intent()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $automatic_gift_draft_withdrawal$
BEGIN
  -- actor_user_id is NULL for database-enforced safety/system transitions.
  -- Explicit recipient withdrawals have a live actor and are already handled
  -- by runAckGatedPrivacyRecoveryOperation; do not emit a second Ledger event.
  IF NEW.action = 'withdrawn' AND NEW.actor_user_id IS NULL THEN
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

REVOKE ALL ON FUNCTION enqueue_automatic_gift_draft_withdrawal_ledger_intent() FROM PUBLIC;

DROP TRIGGER IF EXISTS gift_draft_auto_withdrawal_ledger_intent
  ON gift_address_draft_consent_events;
CREATE TRIGGER gift_draft_auto_withdrawal_ledger_intent
  AFTER INSERT ON gift_address_draft_consent_events
  FOR EACH ROW
  EXECUTE FUNCTION enqueue_automatic_gift_draft_withdrawal_ledger_intent();

COMMENT ON TRIGGER gift_draft_auto_withdrawal_ledger_intent
  ON gift_address_draft_consent_events IS
  'Atomically stages every database-generated withdrawal for later HMAC-pseudonymized Privacy Ledger delivery; excludes explicit ACK-gated recipient withdrawals.';
