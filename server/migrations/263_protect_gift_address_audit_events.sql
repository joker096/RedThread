-- The consent and vault-access event tables were introduced after the
-- original evidence TRUNCATE guards. Row-level append-only triggers do not
-- protect either table from TRUNCATE, and vault access actors need the same
-- immutable pseudonymous provenance as other retained gift audit events.

ALTER TABLE gift_address_vault_access_events
  ADD COLUMN actor_ref UUID;

UPDATE gift_address_vault_access_events
   SET actor_ref = actor_user_id
 WHERE actor_user_id IS NOT NULL;

CREATE OR REPLACE FUNCTION snapshot_gift_address_vault_access_actor()
RETURNS trigger
LANGUAGE plpgsql
AS $gift_vault_actor_snapshot$
BEGIN
  IF NEW.actor_user_id IS NULL AND NEW.actor_ref IS NOT NULL THEN
    RAISE EXCEPTION 'gift vault access actor snapshot requires a live actor on insert'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.actor_user_id IS NOT NULL
     AND NEW.actor_ref IS NOT NULL
     AND NEW.actor_ref IS DISTINCT FROM NEW.actor_user_id THEN
    RAISE EXCEPTION 'gift vault access actor snapshot must match its live reference'
      USING ERRCODE = '23514';
  END IF;
  NEW.actor_ref := COALESCE(NEW.actor_ref, NEW.actor_user_id);
  RETURN NEW;
END;
$gift_vault_actor_snapshot$;

DROP TRIGGER IF EXISTS gift_address_vault_access_events_snapshot_actor
  ON gift_address_vault_access_events;
CREATE TRIGGER gift_address_vault_access_events_snapshot_actor
  BEFORE INSERT ON gift_address_vault_access_events
  FOR EACH ROW EXECUTE FUNCTION snapshot_gift_address_vault_access_actor();

CREATE OR REPLACE FUNCTION prevent_gift_address_vault_access_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $gift_vault_access_immutable$
BEGIN
  -- Preserve the opaque actor snapshot when PostgreSQL applies the actor FK's
  -- ON DELETE SET NULL action. No user-issued UPDATE/DELETE is permitted.
  IF TG_OP = 'UPDATE'
     AND pg_trigger_depth() > 1
     AND OLD.actor_user_id IS NOT NULL
     AND NEW.actor_user_id IS NULL
     AND (to_jsonb(NEW) - 'actor_user_id') = (to_jsonb(OLD) - 'actor_user_id') THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'gift address vault access events are append-only'
    USING ERRCODE = '55000';
END;
$gift_vault_access_immutable$;

DROP TRIGGER IF EXISTS gift_address_vault_access_events_append_only
  ON gift_address_vault_access_events;
CREATE TRIGGER gift_address_vault_access_events_append_only
  BEFORE UPDATE OR DELETE ON gift_address_vault_access_events
  FOR EACH ROW EXECUTE FUNCTION prevent_gift_address_vault_access_event_mutation();

DROP TRIGGER IF EXISTS gift_address_draft_consent_events_no_truncate
  ON gift_address_draft_consent_events;
CREATE TRIGGER gift_address_draft_consent_events_no_truncate
  BEFORE TRUNCATE ON gift_address_draft_consent_events
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_evidence_truncate();

DROP TRIGGER IF EXISTS gift_address_vault_access_events_no_truncate
  ON gift_address_vault_access_events;
CREATE TRIGGER gift_address_vault_access_events_no_truncate
  BEFORE TRUNCATE ON gift_address_vault_access_events
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_evidence_truncate();

COMMENT ON COLUMN gift_address_vault_access_events.actor_ref IS
  'Immutable opaque snapshot of the original actor UUID; retained when the live actor FK is nulled during account erasure.';
COMMENT ON FUNCTION prevent_gift_address_vault_access_event_mutation() IS
  'Protects gift address vault access evidence from UPDATE/DELETE while permitting only nested FK ON DELETE SET NULL for its live actor reference.';
