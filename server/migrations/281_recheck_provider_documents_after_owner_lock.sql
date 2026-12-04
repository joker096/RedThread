-- Recheck provider document ownership after taking the same per-user
-- advisory locks used by document insertion. The pre-lock check alone races:
-- an uncommitted document insert can hold the lock, become visible after the
-- ownership update waits, and otherwise be silently transferred to a new user.

CREATE OR REPLACE FUNCTION guard_provider_account_write_during_erasure()
RETURNS trigger
LANGUAGE plpgsql
AS $provider_account_write_guard$
DECLARE
  v_user_id uuid;
  v_user_ids uuid[];
  v_locked_user_id uuid;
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
      SELECT DISTINCT user_id
        FROM unnest(v_user_ids) AS ids(user_id)
       WHERE user_id IS NOT NULL
       ORDER BY user_id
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

    -- The initial document check must happen after acquiring the lock:
    -- an INSERT may have committed while this UPDATE waited for that lock.
    IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id AND EXISTS (
      SELECT 1
        FROM provider_verification_documents
       WHERE provider_id = OLD.id
    ) THEN
      RAISE EXCEPTION
        'provider ownership changes require purging attached verification documents'
        USING ERRCODE = '55000',
              CONSTRAINT = 'provider_verification_document_purge_required';
    END IF;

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

    -- Re-read and pin provider ownership after taking the account lock.
    -- An owner transfer may have completed between the initial lookup and
    -- lock acquisition; never attach a document under a stale owner's lock.
    PERFORM pg_advisory_xact_lock(hashtext('gift-safety-user:' || v_user_id::text));
    -- Do not take a row lock here: an ownership UPDATE can already hold the
    -- provider row while waiting for this advisory lock. The shared advisory
    -- lock serializes every owner change, so an MVCC re-read is sufficient
    -- and avoids reversing the lock order (advisory lock -> provider row).
    SELECT user_id INTO v_locked_user_id
      FROM partner_providers
     WHERE id = NEW.provider_id;
    IF v_locked_user_id IS DISTINCT FROM v_user_id THEN
      RAISE EXCEPTION
        'provider ownership changed while attaching verification document'
        USING ERRCODE = '55000',
              CONSTRAINT = 'provider_account_erasure_in_progress';
    END IF;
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

COMMENT ON FUNCTION guard_provider_account_write_during_erasure() IS
  'Serializes provider creation, ownership changes and document attachment with account deletion; rechecks attached documents after advisory-lock acquisition.';
