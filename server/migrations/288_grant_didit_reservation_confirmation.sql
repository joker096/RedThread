-- A successful provider create must be durably linked to its reservation.
-- Keep the runtime grant limited to the exact confirmation field; it still
-- cannot rewrite reservation identity, ownership, environment or quota data.
GRANT UPDATE (provider_confirmed_at)
  ON public.identity_verification_session_reservations TO vow_app_runtime;

CREATE OR REPLACE FUNCTION public.guard_identity_verification_session_reservation_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $reservation_guard$
DECLARE
  v_owner oid;
BEGIN
  SELECT relowner INTO v_owner
    FROM pg_class
   WHERE oid = 'public.identity_verification_session_reservations'::regclass;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'reserved' OR NEW.provider_session_id IS NOT NULL
       OR NEW.provider_confirmed_at IS NOT NULL OR NEW.resolved_at IS NOT NULL
       OR (NOT pg_has_role(session_user, 'vow_app_runtime', 'member')
           AND NOT pg_has_role(session_user, v_owner, 'member')) THEN
      RAISE EXCEPTION 'Didit session reservations must begin in the reserved state'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'reserved' THEN
      RAISE EXCEPTION 'ambiguous Didit session reservations cannot be deleted'
        USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.environment IS DISTINCT FROM OLD.environment
     OR NEW.quota_month_start IS DISTINCT FROM OLD.quota_month_start
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Didit session reservation identity is immutable'
      USING ERRCODE = '55000';
  END IF;

  IF OLD.status = 'reserved' AND NEW.status = 'created' THEN
    IF NEW.provider_session_id IS NULL OR NEW.resolved_at IS NOT NULL
       OR NEW.provider_confirmed_at IS NULL
       OR NEW.provider_confirmed_at < OLD.created_at
       OR NEW.provider_confirmed_at > statement_timestamp()
       OR (NOT pg_has_role(session_user, 'vow_app_runtime', 'member')
           AND NOT pg_has_role(session_user, v_owner, 'member')) THEN
      RAISE EXCEPTION 'Didit reservation can be marked created only with a valid provider session confirmation'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'reserved' AND NEW.status = 'rejected' THEN
    IF NEW.provider_session_id IS NOT NULL OR NEW.resolved_at IS NULL
       OR NEW.provider_confirmed_at IS NOT NULL
       OR (NOT pg_has_role(session_user, 'vow_app_runtime', 'member')
           AND NOT pg_has_role(session_user, v_owner, 'member')) THEN
      RAISE EXCEPTION 'Didit reservation rejection requires a definitive no-session result'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'reserved' AND NEW.status = 'reconciled' THEN
    IF NEW.provider_session_id IS NOT NULL OR NEW.resolved_at IS NULL
       OR NEW.provider_confirmed_at IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM public.privacy_recovery_operator_requeue_audit audit
       WHERE audit.transaction_id = txid_current()
         AND audit.target_type = 'didit_reservation'
         AND audit.target_id = OLD.id
         AND audit.from_status = 'reserved'
         AND audit.to_status = 'reconciled'
         AND audit.from_attempts = 0
         AND audit.to_attempts = 0
         AND audit.actor = session_user
    ) THEN
      RAISE EXCEPTION 'ambiguous Didit reservation reconciliation requires same-transaction operator audit'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'invalid Didit session reservation transition'
    USING ERRCODE = '55000';
END;
$reservation_guard$;

ALTER FUNCTION public.guard_identity_verification_session_reservation_lifecycle()
  OWNER TO vow_privacy_recovery_requeue_executor;
REVOKE ALL ON FUNCTION public.guard_identity_verification_session_reservation_lifecycle()
  FROM PUBLIC;

DO $reservation_confirmation_login_boundary$
DECLARE
  login_oid oid;
BEGIN
  SELECT oid INTO login_oid
    FROM pg_roles WHERE rolname = 'vow_app_runtime_login';
  IF login_oid IS NULL THEN
    RAISE NOTICE 'vow_app_runtime_login is not provisioned yet; Didit confirmation privilege check deferred';
    RETURN;
  END IF;
  IF NOT has_column_privilege(login_oid,
       'public.identity_verification_session_reservations', 'provider_confirmed_at', 'UPDATE')
     OR has_table_privilege(login_oid,
       'public.identity_verification_session_reservations', 'DELETE')
     OR has_table_privilege(login_oid,
       'public.identity_verification_session_reservations', 'TRUNCATE')
     OR has_column_privilege(login_oid,
       'public.identity_verification_session_reservations', 'user_id', 'UPDATE')
     OR has_column_privilege(login_oid,
       'public.identity_verification_session_reservations', 'environment', 'UPDATE')
     OR has_column_privilege(login_oid,
       'public.identity_verification_session_reservations', 'quota_month_start', 'UPDATE')
     OR has_column_privilege(login_oid,
       'public.identity_verification_session_reservations', 'id', 'UPDATE')
     OR has_column_privilege(login_oid,
       'public.identity_verification_session_reservations', 'created_at', 'UPDATE') THEN
    RAISE EXCEPTION 'vow_app_runtime_login has an unsafe Didit reservation confirmation privilege';
  END IF;
END;
$reservation_confirmation_login_boundary$;
