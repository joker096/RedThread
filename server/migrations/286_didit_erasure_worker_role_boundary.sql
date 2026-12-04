-- Separate the external provider erasure worker from the general API runtime.
DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker') THEN
    CREATE ROLE vow_didit_erasure_worker NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  ELSIF EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname = 'vow_didit_erasure_worker'
       AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
  ) OR EXISTS (
    SELECT 1 FROM pg_auth_members
     WHERE member = (SELECT oid FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker')
  ) OR EXISTS (
    SELECT 1 FROM pg_class
     WHERE relowner = (SELECT oid FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker')
  ) OR EXISTS (
    SELECT 1 FROM pg_namespace
     WHERE nspowner = (SELECT oid FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker')
  ) OR EXISTS (
    SELECT 1 FROM pg_proc
     WHERE proowner = (SELECT oid FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker')
  ) THEN
    RAISE EXCEPTION 'vow_didit_erasure_worker role has unsafe attributes, memberships or ownership';
  END IF;
END;
$role$;

GRANT USAGE ON SCHEMA public TO vow_didit_erasure_worker;
REVOKE CREATE ON SCHEMA public FROM vow_didit_erasure_worker;

-- The API may enqueue and inspect an obligation, but cannot mark it complete
-- or rewrite retry/receipt state. Only the isolated provider worker may advance it.
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER, UPDATE ON public.identity_verification_erasure_jobs FROM vow_app_runtime;
GRANT SELECT, INSERT ON public.identity_verification_erasure_jobs TO vow_app_runtime;
GRANT SELECT, UPDATE ON public.identity_verification_erasure_jobs TO vow_didit_erasure_worker;

REVOKE ALL ON public.identity_verification_erasure_session_receipts FROM vow_app_runtime;
REVOKE ALL ON public.identity_verification_erasure_user_receipts FROM vow_app_runtime;
GRANT SELECT, INSERT, UPDATE ON public.identity_verification_erasure_session_receipts TO vow_didit_erasure_worker;
GRANT SELECT, INSERT ON public.identity_verification_erasure_user_receipts TO vow_didit_erasure_worker;
CREATE OR REPLACE VIEW public.didit_erasure_reservation_gate
  WITH (security_barrier = true) AS
  SELECT user_id, status, created_at
    FROM public.identity_verification_session_reservations
   WHERE status = 'reserved';
GRANT SELECT ON public.didit_erasure_reservation_gate TO vow_didit_erasure_worker;
REVOKE ALL ON public.didit_erasure_reservation_gate FROM PUBLIC, vow_app_runtime;
REVOKE SELECT ON public.identity_verification_session_reservations FROM vow_didit_erasure_worker;
GRANT SELECT ON public.identity_verification_erasure_session_receipts,
  public.identity_verification_erasure_user_receipts,
  public.identity_verification_session_reservations
  TO vow_privacy_recovery_requeue_executor;

REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.identity_verification_erasure_jobs,
     public.identity_verification_erasure_session_receipts,
     public.identity_verification_erasure_user_receipts
  FROM vow_didit_erasure_worker;

CREATE OR REPLACE FUNCTION public.guard_identity_verification_erasure_job()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $guard$
DECLARE
  v_owner oid;
BEGIN
  SELECT relowner INTO v_owner
    FROM pg_class
   WHERE oid = 'public.identity_verification_erasure_jobs'::regclass;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'queued' OR NEW.attempts <> 0 OR NEW.deletion_generation <> 1
       OR NEW.instruction_id IS DISTINCT FROM ('vow-account-erasure:' || NEW.vendor_data::text || ':g1')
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
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Didit erasure job identity is immutable'
      USING ERRCODE = '55000';
  END IF;
  -- Only the non-owner API runtime is restricted to the dedicated late-session
  -- reopen function. Migration/table owners and the audited requeue executor
  -- must continue through the normal worker/operator transition checks below.
  IF pg_has_role(session_user, 'vow_app_runtime', 'member')
     AND NOT pg_has_role(session_user, 'vow_privacy_recovery_requeue_executor', 'member')
     AND NOT pg_has_role(session_user, v_owner, 'member')
     AND NOT EXISTS (
       SELECT 1 FROM pg_roles WHERE rolname = session_user AND rolsuper
     ) THEN
    IF OLD.status = 'completed' AND NEW.status = 'queued'
       AND NEW.last_error_code = 'didit_session_created_during_erasure'
       AND NEW.completed_at IS NULL
       AND NEW.lease_token IS NULL AND NEW.lease_expires_at IS NULL
       AND NEW.attempts = OLD.attempts
       AND NEW.deletion_generation = OLD.deletion_generation + 1
       AND NEW.sessions_deleted = 0
       AND NEW.instruction_id = 'vow-account-erasure:' || NEW.vendor_data::text || ':g' || NEW.deletion_generation::text
       AND NEW.vendor_data = OLD.vendor_data THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'API runtime may only reopen a completed Didit erasure for a late session creation'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'completed' AND NEW.status = 'queued' THEN
    RAISE EXCEPTION 'completed Didit erasure jobs may reopen only through the account-deletion API'
      USING ERRCODE = '42501';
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
         AND a.from_generation = OLD.deletion_generation
         AND a.to_generation = NEW.deletion_generation
         AND a.actor = session_user
    ) THEN
      RAISE EXCEPTION 'Didit erasure review requeue requires same-transaction operator audit'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.attempts <> OLD.attempts OR NEW.deletion_generation <> OLD.deletion_generation + 1
       OR NEW.instruction_id IS DISTINCT FROM ('vow-account-erasure:' || NEW.vendor_data::text || ':g' || NEW.deletion_generation::text)
       OR NEW.lease_token IS NOT NULL OR NEW.lease_expires_at IS NOT NULL
       OR NEW.completed_at IS NOT NULL OR NEW.last_error_code IS NOT NULL THEN
      RAISE EXCEPTION 'Didit erasure operator requeue state is invalid'
        USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status = 'review' AND NEW.status <> 'review' THEN
    RAISE EXCEPTION 'Didit erasure review requires an audited operator requeue'
      USING ERRCODE = '55000';
  END IF;
  IF NEW.instruction_id IS DISTINCT FROM OLD.instruction_id
     AND NOT (
       OLD.status IN ('completed', 'review') AND NEW.status = 'queued'
       AND NEW.deletion_generation = OLD.deletion_generation + 1
       AND NEW.instruction_id = 'vow-account-erasure:' || NEW.vendor_data::text || ':g' || NEW.deletion_generation::text
     ) THEN
    RAISE EXCEPTION 'Didit instruction ID may change only on a guarded generation advance'
      USING ERRCODE = '55000';
  END IF;
  IF NEW.deletion_generation <> OLD.deletion_generation
     AND NOT (
       OLD.status IN ('completed', 'review') AND NEW.status = 'queued'
       AND NEW.deletion_generation = OLD.deletion_generation + 1
     ) THEN
    RAISE EXCEPTION 'Didit deletion generation may advance only on a guarded reopen'
      USING ERRCODE = '55000';
  END IF;
  IF NEW.status = 'completed' AND OLD.status <> 'completed' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.identity_verification_erasure_user_receipts receipt
       WHERE receipt.vendor_data = NEW.vendor_data
         AND receipt.attempt = NEW.attempts
         AND receipt.deletion_generation = NEW.deletion_generation
         AND receipt.instruction_id = NEW.instruction_id
    ) OR EXISTS (
      SELECT 1 FROM public.identity_verification_erasure_session_receipts receipt
       WHERE receipt.vendor_data = NEW.vendor_data
         AND receipt.instruction_id = NEW.instruction_id
         AND receipt.deletion_generation = NEW.deletion_generation
         AND receipt.status <> 'absence_verified'
    ) OR EXISTS (
      SELECT 1 FROM public.identity_verification_session_reservations reservation
       WHERE reservation.user_id = NEW.vendor_data
         AND reservation.status = 'reserved'
         AND reservation.created_at > statement_timestamp() - INTERVAL '60 seconds'
    ) OR NEW.sessions_deleted <> (
      SELECT COUNT(*)::int
        FROM public.identity_verification_erasure_session_receipts receipt
       WHERE receipt.vendor_data = NEW.vendor_data
         AND receipt.instruction_id = NEW.instruction_id
         AND receipt.deletion_generation = NEW.deletion_generation
         AND receipt.provider_response_received = TRUE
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

CREATE OR REPLACE FUNCTION public.reopen_identity_verification_erasure_job_for_late_session(
  p_vendor_data UUID
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $late_session$
BEGIN
  IF NOT pg_has_role(session_user, 'vow_app_runtime', 'member')
     AND NOT pg_has_role(session_user, 'vow_privacy_recovery_requeue_executor', 'member')
     AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = session_user AND rolsuper) THEN
    RAISE EXCEPTION 'account deletion API role required to reopen Didit erasure'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.identity_verification_erasure_jobs AS job
     SET status = 'queued',
         instruction_id = 'vow-account-erasure:' || job.vendor_data::text || ':g' || (job.deletion_generation + 1)::text,
         deletion_generation = job.deletion_generation + 1,
         completed_at = NULL,
         sessions_deleted = 0,
         next_attempt_at = statement_timestamp(),
         last_error_code = 'didit_session_created_during_erasure',
         updated_at = statement_timestamp()
   WHERE job.vendor_data = p_vendor_data
     AND job.status = 'completed'
     AND EXISTS (
       SELECT 1
         FROM public.identity_verification_session_reservations reservation
        WHERE reservation.user_id = job.vendor_data
          AND reservation.status = 'created'
          AND reservation.provider_session_id IS NOT NULL
          AND reservation.provider_confirmed_at > job.completed_at
     );
  RETURN FOUND;
END;
$late_session$;
ALTER FUNCTION public.reopen_identity_verification_erasure_job_for_late_session(UUID)
  OWNER TO vow_privacy_recovery_requeue_executor;
REVOKE ALL ON FUNCTION public.reopen_identity_verification_erasure_job_for_late_session(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reopen_identity_verification_erasure_job_for_late_session(UUID)
  TO vow_app_runtime;

COMMENT ON ROLE vow_didit_erasure_worker IS
  'Dedicated non-login privilege group for the isolated Didit erasure worker; never grant to the general API runtime.';
