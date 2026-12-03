-- Serialize provider creation and verification-document insertion with the
-- account-deletion session lock (gift-safety-user:<user UUID>). The deletion
-- route holds this lock from its preflight through Paddle reconciliation and
-- until deletion_pending_at is committed. Without database-side participation,
-- a document could be attached after preflight but before external billing
-- cancellation, forcing a late abort after a non-transactional side effect.

CREATE OR REPLACE FUNCTION guard_provider_account_write_during_erasure()
RETURNS trigger
LANGUAGE plpgsql
AS $provider_account_write_guard$
DECLARE
  v_user_id uuid;
  v_user_ids uuid[];
  v_status text;
BEGIN
  IF TG_TABLE_NAME = 'partner_providers' THEN
    IF TG_OP = 'UPDATE' THEN
      v_user_ids := ARRAY[OLD.user_id, NEW.user_id];
    ELSE
      v_user_ids := ARRAY[NEW.user_id];
    END IF;

    -- Stable ordering prevents deadlocks when ownership is transferred.
    FOR v_user_id IN
      SELECT DISTINCT candidate
        FROM unnest(v_user_ids) AS candidate
       WHERE candidate IS NOT NULL
       ORDER BY candidate
    LOOP
      PERFORM pg_advisory_xact_lock(hashtext('gift-safety-user:' || v_user_id::text));
      SELECT status INTO v_status
        FROM users
       WHERE id = v_user_id
       FOR SHARE;
      IF v_status IS DISTINCT FROM 'active' THEN
        RAISE EXCEPTION
          'provider account is unavailable during account erasure'
          USING ERRCODE = '55000',
                CONSTRAINT = 'provider_account_erasure_in_progress';
      END IF;
    END LOOP;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'provider_verification_documents' AND TG_OP = 'INSERT' THEN
    SELECT user_id INTO v_user_id
      FROM partner_providers
     WHERE id = NEW.provider_id;
    IF v_user_id IS NULL THEN
      RAISE EXCEPTION 'provider account is unavailable'
        USING ERRCODE = '55000',
              CONSTRAINT = 'provider_account_erasure_in_progress';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('gift-safety-user:' || v_user_id::text));
    SELECT status INTO v_status
      FROM users
     WHERE id = v_user_id
     FOR SHARE;
    IF v_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION
        'provider verification document cannot be attached during account erasure'
        USING ERRCODE = '55000',
              CONSTRAINT = 'provider_account_erasure_in_progress';
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$provider_account_write_guard$;

DROP TRIGGER IF EXISTS partner_provider_account_erasure_write_guard ON partner_providers;
CREATE TRIGGER partner_provider_account_erasure_write_guard
  BEFORE INSERT OR UPDATE OF user_id
  ON partner_providers
  FOR EACH ROW
  EXECUTE FUNCTION guard_provider_account_write_during_erasure();

DROP TRIGGER IF EXISTS provider_document_account_erasure_insert_guard ON provider_verification_documents;
CREATE TRIGGER provider_document_account_erasure_insert_guard
  BEFORE INSERT
  ON provider_verification_documents
  FOR EACH ROW
  EXECUTE FUNCTION guard_provider_account_write_during_erasure();

COMMENT ON FUNCTION guard_provider_account_write_during_erasure() IS
  'Serializes provider creation, ownership changes and document attachment with account deletion; refuses writes after deletion_pending_at closes the account.';
