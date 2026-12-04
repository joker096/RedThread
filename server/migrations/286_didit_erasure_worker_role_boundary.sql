-- Separate the external provider erasure worker from the general API runtime.
DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker') THEN
    CREATE ROLE vow_didit_erasure_worker NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  ELSIF EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname = 'vow_didit_erasure_worker'
       AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
  ) THEN
    RAISE EXCEPTION 'vow_didit_erasure_worker role has unsafe attributes';
  END IF;
END;
$role$;

GRANT USAGE ON SCHEMA public TO vow_didit_erasure_worker;

-- The API may enqueue and inspect an obligation, but cannot mark it complete
-- or rewrite retry/receipt state. Only the isolated provider worker may advance it.
REVOKE UPDATE ON public.identity_verification_erasure_jobs FROM vow_app_runtime;
GRANT SELECT, INSERT ON public.identity_verification_erasure_jobs TO vow_app_runtime;
GRANT SELECT, UPDATE ON public.identity_verification_erasure_jobs TO vow_didit_erasure_worker;

REVOKE ALL ON public.identity_verification_erasure_session_receipts FROM vow_app_runtime;
REVOKE ALL ON public.identity_verification_erasure_user_receipts FROM vow_app_runtime;
GRANT SELECT, INSERT, UPDATE ON public.identity_verification_erasure_session_receipts TO vow_didit_erasure_worker;
GRANT SELECT, INSERT ON public.identity_verification_erasure_user_receipts TO vow_didit_erasure_worker;
GRANT SELECT ON public.identity_verification_session_reservations TO vow_didit_erasure_worker;

REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.identity_verification_erasure_jobs,
     public.identity_verification_erasure_session_receipts,
     public.identity_verification_erasure_user_receipts
  FROM vow_didit_erasure_worker;

CREATE OR REPLACE FUNCTION public.guard_identity_verification_erasure_job()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $guard$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'queued' OR NEW.attempts <> 0
       OR NEW.lease_token IS NOT NULL OR NEW.lease_expires_at IS NOT NULL
       OR NEW.sessions_deleted <> 0 OR NEW.completed_at IS NOT NULL
       OR NEW.last_error_code IS NOT NULL THEN
      RAISE EXCEPTION 'new Didit erasure obligations must begin in queued state'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Didit erasure obligations are durable and cannot be deleted'
      USING ERRCODE = '55000';
  END IF;
  IF NEW.vendor_data IS DISTINCT FROM OLD.vendor_data
     OR NEW.instruction_id IS DISTINCT FROM OLD.instruction_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Didit erasure job identity is immutable'
      USING ERRCODE = '55000';
  END IF;
  IF OLD.status = 'completed' AND NEW.status = 'queued' THEN
    IF NEW.last_error_code IS DISTINCT FROM 'didit_session_created_during_erasure'
       OR NEW.completed_at IS NOT NULL OR NEW.lease_token IS NOT NULL
       OR NEW.lease_expires_at IS NOT NULL THEN
      RAISE EXCEPTION 'completed Didit erasure may only reopen for a late session creation'
        USING ERRCODE = '55000';
    END IF;
  END IF;
  IF OLD.status = 'review' AND NEW.status = 'queued' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.privacy_recovery_operator_requeue_audit a
       WHERE a.transaction_id = txid_current()
         AND a.target_type = 'didit_erasure'
         AND a.target_id = OLD.vendor_data
         AND a.from_status = OLD.status
         AND a.to_status = NEW.status
         AND a.from_attempts = OLD.attempts
         AND a.to_attempts = NEW.attempts
         AND a.actor = session_user
    ) THEN
      RAISE EXCEPTION 'Didit erasure review requeue requires same-transaction operator audit'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.attempts <> 0 OR NEW.lease_token IS NOT NULL OR NEW.lease_expires_at IS NOT NULL
       OR NEW.completed_at IS NOT NULL OR NEW.last_error_code IS NOT NULL THEN
      RAISE EXCEPTION 'Didit erasure operator requeue state is invalid'
        USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status = 'review' AND NEW.status <> 'review' THEN
    RAISE EXCEPTION 'Didit erasure review requires an audited operator requeue'
      USING ERRCODE = '55000';
  END IF;
  IF NEW.status = 'completed' AND OLD.status <> 'completed' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.identity_verification_erasure_user_receipts receipt
       WHERE receipt.vendor_data = NEW.vendor_data
         AND receipt.attempt = NEW.attempts
         AND receipt.instruction_id = NEW.instruction_id
    ) OR EXISTS (
      SELECT 1 FROM public.identity_verification_erasure_session_receipts receipt
       WHERE receipt.vendor_data = NEW.vendor_data
         AND receipt.instruction_id = NEW.instruction_id
         AND receipt.status <> 'absence_verified'
    ) OR EXISTS (
      SELECT 1 FROM public.identity_verification_session_reservations reservation
       WHERE reservation.user_id = NEW.vendor_data
         AND reservation.status = 'reserved'
         AND reservation.created_at > statement_timestamp() - INTERVAL '60 seconds'
    ) THEN
      RAISE EXCEPTION 'Didit erasure cannot complete without provider receipts and verified session absence'
        USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NEW;
END;
$guard$;

DROP TRIGGER IF EXISTS identity_verification_erasure_jobs_guard
  ON public.identity_verification_erasure_jobs;
CREATE TRIGGER identity_verification_erasure_jobs_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.identity_verification_erasure_jobs
  FOR EACH ROW EXECUTE FUNCTION public.guard_identity_verification_erasure_job();

CREATE OR REPLACE FUNCTION public.reopen_didit_erasure_job_for_late_session(
  p_vendor_data UUID
)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $reopen$
DECLARE v_status TEXT;
BEGIN
  IF NOT pg_has_role(session_user, 'vow_app_runtime', 'member')
     OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = session_user AND rolsuper)
     OR EXISTS (
       SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname = 'identity_verification_erasure_jobs'
          AND pg_has_role(session_user, c.relowner, 'MEMBER')
     ) THEN
    RAISE EXCEPTION 'Didit late-session reopen requires the API runtime login'
      USING ERRCODE = '42501';
  END IF;
  IF p_vendor_data IS NULL THEN
    RAISE EXCEPTION 'Didit late-session reopen requires vendor_data'
      USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('gift-safety-user:' || p_vendor_data::text));
  SELECT status INTO v_status
    FROM public.identity_verification_erasure_jobs
   WHERE vendor_data = p_vendor_data
   FOR UPDATE;
  IF NOT FOUND OR v_status <> 'completed' THEN
    RETURN FALSE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.identity_verification_session_reservations
     WHERE user_id = p_vendor_data AND status = 'reserved'
  ) THEN
    RETURN FALSE;
  END IF;
  UPDATE public.identity_verification_erasure_jobs
     SET status = 'queued', completed_at = NULL, lease_token = NULL,
         lease_expires_at = NULL, next_attempt_at = statement_timestamp(),
         last_error_code = 'didit_session_created_during_erasure',
         updated_at = statement_timestamp()
   WHERE vendor_data = p_vendor_data AND status = 'completed';
  RETURN FOUND;
END;
$reopen$;

GRANT SELECT ON public.identity_verification_session_reservations
  TO vow_privacy_recovery_requeue_executor;
GRANT EXECUTE ON FUNCTION public.reopen_didit_erasure_job_for_late_session(UUID)
  TO vow_app_runtime;
REVOKE ALL ON FUNCTION public.reopen_didit_erasure_job_for_late_session(UUID) FROM PUBLIC;
ALTER FUNCTION public.reopen_didit_erasure_job_for_late_session(UUID)
  OWNER TO vow_privacy_recovery_requeue_executor;

COMMENT ON ROLE vow_didit_erasure_worker IS
  'Dedicated non-login privilege group for the isolated Didit erasure worker; never grant to the general API runtime.';
