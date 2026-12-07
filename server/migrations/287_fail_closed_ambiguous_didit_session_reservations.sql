-- An ambiguous Didit session-create request remains an erasure blocker until
-- its provider outcome is resolved. Age alone is never proof that no session
-- will appear after the worker's final vendor_data listing.
ALTER TABLE public.identity_verification_session_reservations
  DROP CONSTRAINT IF EXISTS identity_verification_session_reservations_status_check;
ALTER TABLE public.identity_verification_session_reservations
  ADD CONSTRAINT identity_verification_session_reservations_status_check
  CHECK (status IN ('reserved', 'created', 'rejected', 'reconciled'));

ALTER TABLE public.identity_verification_session_reservations
  ADD COLUMN resolved_at TIMESTAMPTZ,
  ADD CONSTRAINT identity_verification_session_reservations_resolution_check
  CHECK (
    (status IN ('reserved', 'created') AND resolved_at IS NULL)
    OR (status IN ('rejected', 'reconciled') AND resolved_at IS NOT NULL)
  );

ALTER TABLE public.identity_verification_session_reservations
  ADD COLUMN provider_confirmed_at TIMESTAMPTZ;

-- Preserve existing successful session locators, but treat malformed historical
-- "created" rows without a provider ID as unresolved rather than trusted.
UPDATE public.identity_verification_session_reservations
   SET status = 'reserved'
 WHERE status = 'created' AND provider_session_id IS NULL;
UPDATE public.identity_verification_session_reservations
   SET provider_confirmed_at = created_at
 WHERE status = 'created' AND provider_session_id IS NOT NULL;

ALTER TABLE public.identity_verification_session_reservations
  ADD CONSTRAINT identity_verification_session_reservations_provider_confirmation_check
  CHECK (
    (status = 'created' AND provider_session_id IS NOT NULL AND provider_confirmed_at IS NOT NULL)
    OR (status <> 'created' AND provider_confirmed_at IS NULL)
  );

ALTER TABLE public.privacy_recovery_operator_requeue_audit
  DROP CONSTRAINT IF EXISTS privacy_recovery_operator_requeue_audit_target_type_check;
ALTER TABLE public.privacy_recovery_operator_requeue_audit
  ADD CONSTRAINT privacy_recovery_operator_requeue_audit_target_type_check
  CHECK (target_type IN (
    'ledger_outbox', 'identity_l3_purge', 'identity_l3_consent_retry',
    'didit_erasure', 'didit_reservation'
  ));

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
       OR (NOT pg_has_role(session_user, 'vow_app_runtime', 'member')
           AND NOT pg_has_role(session_user, v_owner, 'member')) THEN
      RAISE EXCEPTION 'Didit reservation can be marked created only with a provider session ID'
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

DROP TRIGGER IF EXISTS identity_verification_session_reservation_lifecycle_guard
  ON public.identity_verification_session_reservations;
CREATE TRIGGER identity_verification_session_reservation_lifecycle_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.identity_verification_session_reservations
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_identity_verification_session_reservation_lifecycle();

CREATE OR REPLACE FUNCTION public.prevent_identity_verification_session_reservation_truncate()
RETURNS trigger
LANGUAGE plpgsql
AS $reservation_truncate$
BEGIN
  RAISE EXCEPTION 'Didit session reservations cannot be truncated'
    USING ERRCODE = '55000';
END;
$reservation_truncate$;

DROP TRIGGER IF EXISTS identity_verification_session_reservations_no_truncate
  ON public.identity_verification_session_reservations;
CREATE TRIGGER identity_verification_session_reservations_no_truncate
  BEFORE TRUNCATE ON public.identity_verification_session_reservations
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.prevent_identity_verification_session_reservation_truncate();

-- The runtime may record a successful create or a definitive provider rejection,
-- but cannot delete or manually reconcile an ambiguous reservation.
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER, UPDATE
  ON public.identity_verification_session_reservations FROM vow_app_runtime;
GRANT UPDATE (status, provider_session_id, resolved_at)
  ON public.identity_verification_session_reservations TO vow_app_runtime;

-- Revalidate the actual runtime LOGIN when it has been provisioned. The API
-- may record a provider outcome but must not erase or reassign a reservation.
DO $reservation_login_boundary$
DECLARE
  login_oid oid;
BEGIN
  SELECT oid INTO login_oid
    FROM pg_roles WHERE rolname = 'vow_app_runtime_login';
  IF login_oid IS NULL THEN
    RAISE NOTICE 'vow_app_runtime_login is not provisioned yet; Didit reservation login check deferred';
    RETURN;
  END IF;
  IF has_table_privilege(login_oid, 'public.identity_verification_session_reservations', 'DELETE')
     OR has_table_privilege(login_oid, 'public.identity_verification_session_reservations', 'TRUNCATE')
     OR has_table_privilege(login_oid, 'public.identity_verification_session_reservations', 'REFERENCES')
     OR has_table_privilege(login_oid, 'public.identity_verification_session_reservations', 'TRIGGER')
     OR NOT has_column_privilege(login_oid, 'public.identity_verification_session_reservations', 'status', 'UPDATE')
     OR NOT has_column_privilege(login_oid, 'public.identity_verification_session_reservations', 'provider_session_id', 'UPDATE')
     OR NOT has_column_privilege(login_oid, 'public.identity_verification_session_reservations', 'resolved_at', 'UPDATE')
     OR has_column_privilege(login_oid, 'public.identity_verification_session_reservations', 'user_id', 'UPDATE')
     OR has_column_privilege(login_oid, 'public.identity_verification_session_reservations', 'environment', 'UPDATE')
     OR has_column_privilege(login_oid, 'public.identity_verification_session_reservations', 'quota_month_start', 'UPDATE')
     OR has_column_privilege(login_oid, 'public.identity_verification_session_reservations', 'id', 'UPDATE')
     OR has_column_privilege(login_oid, 'public.identity_verification_session_reservations', 'created_at', 'UPDATE') THEN
    RAISE EXCEPTION 'vow_app_runtime_login has an unsafe Didit reservation privilege';
  END IF;
END;
$reservation_login_boundary$;

GRANT SELECT, UPDATE ON public.identity_verification_session_reservations
  TO vow_privacy_recovery_requeue_executor;
GRANT SELECT ON public.identity_verification_erasure_session_receipts
  TO vow_privacy_recovery_requeue_executor;

-- The worker gets only the created provider session locators it must erase;
-- it does not receive SELECT on the full reservation table.
CREATE OR REPLACE VIEW public.didit_erasure_created_session_locators
  WITH (security_barrier = true) AS
  SELECT user_id, provider_session_id
    FROM public.identity_verification_session_reservations
   WHERE status = 'created' AND provider_session_id IS NOT NULL;
REVOKE ALL ON public.didit_erasure_created_session_locators
  FROM PUBLIC, vow_app_runtime;
GRANT SELECT ON public.didit_erasure_created_session_locators
  TO vow_didit_erasure_worker;

DO $worker_view_runtime_boundary$
DECLARE
  login_oid oid;
BEGIN
  SELECT oid INTO login_oid
    FROM pg_roles WHERE rolname = 'vow_app_runtime_login';
  IF login_oid IS NOT NULL AND (
       has_table_privilege(login_oid, 'public.didit_erasure_reservation_gate', 'SELECT')
       OR has_table_privilege(login_oid, 'public.didit_erasure_created_session_locators', 'SELECT')
     ) THEN
    RAISE EXCEPTION 'vow_app_runtime_login must not read Didit worker-only reservation views';
  END IF;
END;
$worker_view_runtime_boundary$;
GRANT USAGE, CREATE ON SCHEMA public TO vow_privacy_recovery_requeue_executor;
GRANT vow_privacy_recovery_requeue_executor TO CURRENT_USER;
ALTER FUNCTION public.guard_identity_verification_session_reservation_lifecycle()
  OWNER TO vow_privacy_recovery_requeue_executor;
REVOKE ALL ON FUNCTION public.guard_identity_verification_session_reservation_lifecycle() FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.reconcile_didit_session_creation_reservations(
  p_vendor_data UUID, p_ticket_ref TEXT, p_reason TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $reconcile$
DECLARE
  v_status TEXT;
  v_last_error_code TEXT;
  v_reservation RECORD;
  v_resolved INTEGER := 0;
BEGIN
  IF NOT pg_has_role(session_user, 'vow_privacy_recovery_operator', 'member')
     OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = session_user AND rolsuper)
     OR EXISTS (
       SELECT 1 FROM pg_class c
        WHERE c.oid IN (
          'public.identity_verification_erasure_jobs'::regclass,
          'public.identity_verification_session_reservations'::regclass,
          'public.privacy_recovery_operator_requeue_audit'::regclass
        )
        AND pg_has_role(session_user, c.relowner, 'MEMBER')
     )
     OR EXISTS (
       SELECT 1 FROM pg_namespace n
        WHERE n.nspname = 'public'
          AND pg_has_role(session_user, n.nspowner, 'MEMBER')
     ) THEN
    RAISE EXCEPTION 'dedicated non-owner privacy recovery operator login required'
      USING ERRCODE = '42501';
  END IF;
  IF p_vendor_data IS NULL OR p_ticket_ref IS NULL
     OR p_ticket_ref !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{2,127}$'
     OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 12 AND 500 THEN
    RAISE EXCEPTION 'reservation reconciliation requires a valid target, ticket and reason'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('gift-safety-user:' || p_vendor_data::text));
  SELECT status, last_error_code INTO v_status, v_last_error_code
    FROM public.identity_verification_erasure_jobs
   WHERE vendor_data = p_vendor_data
   FOR UPDATE;
  IF NOT FOUND OR v_status <> 'review'
     OR v_last_error_code <> 'didit_session_creation_reservation_ambiguous' THEN
    RAISE EXCEPTION 'Didit erasure job is not awaiting ambiguous-session reconciliation'
      USING ERRCODE = '55000';
  END IF;

  FOR v_reservation IN
    SELECT id
      FROM public.identity_verification_session_reservations
     WHERE user_id = p_vendor_data
       AND status = 'reserved'
       AND created_at <= statement_timestamp() - INTERVAL '60 seconds'
     ORDER BY id
     FOR UPDATE
  LOOP
    INSERT INTO public.privacy_recovery_operator_requeue_audit
      (target_type, target_id, from_status, to_status, from_attempts, to_attempts,
       actor, ticket_ref, reason)
    VALUES ('didit_reservation', v_reservation.id, 'reserved', 'reconciled',
            0, 0, session_user, p_ticket_ref, btrim(p_reason));

    UPDATE public.identity_verification_session_reservations
       SET status = 'reconciled', resolved_at = statement_timestamp()
     WHERE id = v_reservation.id AND status = 'reserved';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Didit reservation changed during reconciliation'
        USING ERRCODE = '40001';
    END IF;
    v_resolved := v_resolved + 1;
  END LOOP;

  IF v_resolved = 0 THEN
    RAISE EXCEPTION 'no stale ambiguous Didit reservations are available to reconcile'
      USING ERRCODE = '55000';
  END IF;

  -- The existing audited requeue advances the erasure generation and rotates
  -- instruction/idempotency keys. The worker will enumerate vendor_data again,
  -- deleting any sessions created by the formerly ambiguous request.
  PERFORM public.requeue_identity_verification_erasure_job(
    p_vendor_data, p_ticket_ref, p_reason
  );
  RETURN v_resolved;
END;
$reconcile$;

ALTER FUNCTION public.reconcile_didit_session_creation_reservations(UUID,TEXT,TEXT)
  OWNER TO vow_privacy_recovery_requeue_executor;
REVOKE ALL ON FUNCTION public.reconcile_didit_session_creation_reservations(UUID,TEXT,TEXT)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reconcile_didit_session_creation_reservations(UUID,TEXT,TEXT)
  TO vow_privacy_recovery_operator;

CREATE OR REPLACE FUNCTION public.guard_didit_erasure_completion_has_no_ambiguous_reservations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $completion_guard$
BEGIN
  IF NEW.status = 'completed' AND OLD.status <> 'completed'
     AND (
       EXISTS (
         SELECT 1
           FROM public.identity_verification_session_reservations
          WHERE user_id = NEW.vendor_data
            AND status = 'reserved'
       )
       OR EXISTS (
         SELECT 1
           FROM public.identity_verification_session_reservations reservation
          WHERE reservation.user_id = NEW.vendor_data
            AND reservation.status = 'created'
            AND reservation.provider_session_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1
                FROM public.identity_verification_erasure_session_receipts receipt
               WHERE receipt.vendor_data = NEW.vendor_data
                 AND receipt.session_id = reservation.provider_session_id
                 AND receipt.status = 'absence_verified'
            )
       )
     ) THEN
    RAISE EXCEPTION 'Didit erasure cannot complete while a session reservation is unresolved or lacks an absence receipt'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$completion_guard$;

DROP TRIGGER IF EXISTS didit_erasure_completion_requires_resolved_reservations
  ON public.identity_verification_erasure_jobs;
CREATE TRIGGER didit_erasure_completion_requires_resolved_reservations
  BEFORE UPDATE OF status ON public.identity_verification_erasure_jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_didit_erasure_completion_has_no_ambiguous_reservations();

ALTER FUNCTION public.guard_didit_erasure_completion_has_no_ambiguous_reservations()
  OWNER TO vow_privacy_recovery_requeue_executor;
REVOKE ALL ON FUNCTION public.guard_didit_erasure_completion_has_no_ambiguous_reservations()
  FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM vow_privacy_recovery_requeue_executor;
REVOKE vow_privacy_recovery_requeue_executor FROM CURRENT_USER;


COMMENT ON FUNCTION public.reconcile_didit_session_creation_reservations(UUID,TEXT,TEXT) IS
  'Ticketed operator attestation that an ambiguous Didit create request has settled; resolves stale reservations and requeues the durable erasure saga so the worker enumerates vendor_data again.';
