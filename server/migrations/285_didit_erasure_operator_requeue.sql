-- Controlled, ticketed requeue for Didit jobs that entered provider review.
-- Reuses the dedicated privacy-recovery operator role and append-only audit.
ALTER TABLE public.privacy_recovery_operator_requeue_audit
  DROP CONSTRAINT IF EXISTS privacy_recovery_operator_requeue_audit_target_type_check;
ALTER TABLE public.privacy_recovery_operator_requeue_audit
  ADD CONSTRAINT privacy_recovery_operator_requeue_audit_target_type_check
  CHECK (target_type IN (
    'ledger_outbox', 'identity_l3_purge', 'identity_l3_consent_retry', 'didit_erasure'
  ));

ALTER TABLE public.privacy_recovery_operator_requeue_audit
  DROP CONSTRAINT IF EXISTS privacy_recovery_operator_requeue_audit_to_attempts_check;
ALTER TABLE public.privacy_recovery_operator_requeue_audit
  ADD CONSTRAINT privacy_recovery_operator_requeue_audit_to_attempts_check
  CHECK (to_attempts >= 0);

ALTER TABLE public.privacy_recovery_operator_requeue_audit
  ADD COLUMN from_generation INTEGER,
  ADD COLUMN to_generation INTEGER;
ALTER TABLE public.privacy_recovery_operator_requeue_audit
  ADD CONSTRAINT privacy_recovery_operator_requeue_audit_generation_check
  CHECK (
    (target_type = 'didit_erasure' AND from_generation > 0 AND to_generation = from_generation + 1)
    OR
    (target_type <> 'didit_erasure' AND from_generation IS NULL AND to_generation IS NULL)
  );

CREATE OR REPLACE FUNCTION public.guard_identity_verification_erasure_job()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $guard$
BEGIN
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
  IF OLD.status = 'completed' AND NEW.status <> 'queued' THEN
    RAISE EXCEPTION 'completed Didit erasure may only be reopened for a late session race'
      USING ERRCODE = '55000';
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
       OR NEW.lease_token IS NOT NULL OR NEW.lease_expires_at IS NOT NULL
       OR NEW.completed_at IS NOT NULL OR NEW.last_error_code IS NOT NULL
       OR NEW.vendor_data IS DISTINCT FROM OLD.vendor_data
       OR NEW.instruction_id IS DISTINCT FROM (
            'vow-account-erasure:' || OLD.vendor_data::text || ':g' ||
            (OLD.deletion_generation + 1)::text
          ) THEN
      RAISE EXCEPTION 'Didit erasure operator requeue state is invalid'
        USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status = 'review' AND NEW.status <> 'review' THEN
    RAISE EXCEPTION 'Didit erasure review requires an audited operator requeue'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$guard$;

CREATE OR REPLACE FUNCTION public.requeue_identity_verification_erasure_job(
  p_vendor_data UUID, p_ticket_ref TEXT, p_reason TEXT
)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $requeue$
DECLARE v_status TEXT; v_attempts INTEGER; v_generation INTEGER;
BEGIN
  IF NOT pg_has_role(session_user, 'vow_privacy_recovery_operator', 'member')
     OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = session_user AND rolsuper)
     OR EXISTS (
       SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN ('identity_verification_erasure_jobs',
                            'privacy_recovery_operator_requeue_audit')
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
    RAISE EXCEPTION 'operator requeue requires a valid target, ticket and reason'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('gift-safety-user:' || p_vendor_data::text));
  SELECT status, attempts, deletion_generation INTO v_status, v_attempts, v_generation
    FROM public.identity_verification_erasure_jobs
   WHERE vendor_data = p_vendor_data
   FOR UPDATE;
  IF NOT FOUND OR v_status <> 'review' THEN
    RAISE EXCEPTION 'Didit erasure target is not awaiting operator review'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.privacy_recovery_operator_requeue_audit
    (target_type,target_id,from_status,to_status,from_attempts,to_attempts,
     from_generation,to_generation,actor,ticket_ref,reason)
  VALUES ('didit_erasure',p_vendor_data,'review','queued',v_attempts,v_attempts,
          v_generation,v_generation + 1,session_user,p_ticket_ref,btrim(p_reason));

  UPDATE public.identity_verification_erasure_jobs
     SET status='queued',
         instruction_id = 'vow-account-erasure:' || p_vendor_data::text || ':g' || (v_generation + 1)::text,
         deletion_generation = v_generation + 1,
         next_attempt_at=statement_timestamp(),
         lease_token=NULL, lease_expires_at=NULL, completed_at=NULL,
         sessions_deleted=0,
         last_error_code=NULL, updated_at=statement_timestamp()
   WHERE vendor_data=p_vendor_data AND status='review';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Didit erasure state changed during operator requeue'
      USING ERRCODE = '40001';
  END IF;
  RETURN p_vendor_data;
END;
$requeue$;

GRANT USAGE, CREATE ON SCHEMA public TO vow_privacy_recovery_requeue_executor;
GRANT SELECT, UPDATE ON public.identity_verification_erasure_jobs
  TO vow_privacy_recovery_requeue_executor;
GRANT SELECT, INSERT ON public.privacy_recovery_operator_requeue_audit
  TO vow_privacy_recovery_requeue_executor;
GRANT vow_privacy_recovery_requeue_executor TO CURRENT_USER;

ALTER FUNCTION public.guard_identity_verification_erasure_job() OWNER TO vow_privacy_recovery_requeue_executor;
ALTER FUNCTION public.requeue_identity_verification_erasure_job(UUID,TEXT,TEXT)
  OWNER TO vow_privacy_recovery_requeue_executor;

REVOKE CREATE ON SCHEMA public FROM vow_privacy_recovery_requeue_executor;
REVOKE vow_privacy_recovery_requeue_executor FROM CURRENT_USER;
REVOKE ALL ON FUNCTION public.guard_identity_verification_erasure_job() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.requeue_identity_verification_erasure_job(UUID,TEXT,TEXT) FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO vow_privacy_recovery_operator;
GRANT SELECT ON public.identity_verification_erasure_jobs TO vow_privacy_recovery_operator;
GRANT EXECUTE ON FUNCTION public.requeue_identity_verification_erasure_job(UUID,TEXT,TEXT)
  TO vow_privacy_recovery_operator;

COMMENT ON FUNCTION public.requeue_identity_verification_erasure_job(UUID,TEXT,TEXT) IS
  'Requeues a Didit provider-erasure review only after an explicit ticketed action by the dedicated non-owner privacy recovery operator; writes same-transaction append-only audit.';
