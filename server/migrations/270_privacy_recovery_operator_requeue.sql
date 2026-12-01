-- Controlled, audited recovery for terminal privacy Ledger and L3 purge jobs.
-- Event identities/payloads and purge obligations remain immutable; only retry state
-- may be reset through the SECURITY DEFINER functions below.
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vow_privacy_recovery_operator') THEN
    CREATE ROLE vow_privacy_recovery_operator NOLOGIN NOINHERIT
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vow_privacy_recovery_requeue_executor') THEN
    CREATE ROLE vow_privacy_recovery_requeue_executor NOLOGIN NOINHERIT
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname IN ('vow_privacy_recovery_operator', 'vow_privacy_recovery_requeue_executor')
       AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
  ) THEN
    RAISE EXCEPTION 'privacy recovery roles have unsafe attributes';
  END IF;
END;
$roles$;

CREATE TABLE IF NOT EXISTS public.privacy_recovery_operator_requeue_audit (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('ledger_outbox', 'identity_l3_purge', 'identity_l3_consent_retry')),
  target_id UUID NOT NULL,
  from_status TEXT NOT NULL,
  to_status TEXT NOT NULL,
  from_attempts INTEGER NOT NULL CHECK (from_attempts >= 0),
  to_attempts INTEGER NOT NULL CHECK (to_attempts = 0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 128),
  ticket_ref TEXT NOT NULL CHECK (length(ticket_ref) BETWEEN 3 AND 128),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 12 AND 500),
  transaction_id BIGINT NOT NULL DEFAULT txid_current(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (transaction_id, target_type, target_id)
);

CREATE OR REPLACE FUNCTION public.prevent_privacy_recovery_requeue_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $audit$
BEGIN
  IF TG_LEVEL = 'STATEMENT' THEN RETURN NULL; END IF;
  RAISE EXCEPTION 'privacy recovery operator audit is append-only' USING ERRCODE = '55000';
END;
$audit$;

DROP TRIGGER IF EXISTS privacy_recovery_requeue_audit_no_mutation
  ON public.privacy_recovery_operator_requeue_audit;
CREATE TRIGGER privacy_recovery_requeue_audit_no_mutation
  BEFORE UPDATE OR DELETE ON public.privacy_recovery_operator_requeue_audit
  FOR EACH ROW EXECUTE FUNCTION public.prevent_privacy_recovery_requeue_audit_mutation();
DROP TRIGGER IF EXISTS privacy_recovery_requeue_audit_no_truncate
  ON public.privacy_recovery_operator_requeue_audit;
CREATE TRIGGER privacy_recovery_requeue_audit_no_truncate
  BEFORE TRUNCATE ON public.privacy_recovery_operator_requeue_audit
  FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_privacy_recovery_requeue_audit_mutation();

CREATE OR REPLACE FUNCTION public.guard_privacy_recovery_outbox_requeue()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $guard$
BEGIN
  IF OLD.status = 'dead' AND NEW.status = 'pending' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.privacy_recovery_operator_requeue_audit a
       WHERE a.transaction_id = txid_current()
         AND a.target_type = 'ledger_outbox' AND a.target_id = OLD.event_id
         AND a.from_status = OLD.status AND a.to_status = NEW.status
         AND a.from_attempts = OLD.attempts AND a.to_attempts = NEW.attempts
         AND a.actor = session_user
    ) THEN
      RAISE EXCEPTION 'ledger outbox requeue requires same-transaction operator audit' USING ERRCODE = '42501';
    END IF;
    IF NEW.attempts <> 0 OR NEW.lease_token IS NOT NULL OR NEW.lease_expires_at IS NOT NULL
       OR NEW.ledger_sequence IS NOT NULL OR NEW.acknowledged_at IS NOT NULL
       OR NEW.last_error_code IS NOT NULL OR NEW.event_id IS DISTINCT FROM OLD.event_id
       OR NEW.event_payload IS DISTINCT FROM OLD.event_payload THEN
      RAISE EXCEPTION 'ledger outbox requeue state is invalid' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$guard$;

CREATE OR REPLACE FUNCTION public.guard_identity_l3_purge_requeue()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $guard$
BEGIN
  IF OLD.status = 'failed' AND NEW.status = 'queued' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.privacy_recovery_operator_requeue_audit a
       WHERE a.transaction_id = txid_current()
         AND a.target_type = 'identity_l3_purge' AND a.target_id = OLD.id
         AND a.from_status = OLD.status AND a.to_status = NEW.status
         AND a.from_attempts = OLD.attempts AND a.to_attempts = NEW.attempts
         AND a.actor = session_user
    ) THEN
      -- The authenticated L3-consent withdrawal route also retries failed
      -- purge jobs. Permit that narrow path only while a matching immutable
      -- withdrawal event is the current consent state for this same user.
      IF EXISTS (
        SELECT 1
          FROM public.identity_l3_submissions s
          JOIN public.identity_l3_consents c ON c.user_id = s.user_id
          JOIN public.identity_l3_consent_events e
            ON e.user_id = c.user_id
           AND e.event_type = 'withdrawn'
           AND e.consent_version = c.consent_version
           AND e.occurred_at = c.withdrawn_at
         WHERE s.id = OLD.submission_id
           AND s.user_id = OLD.user_id
           AND s.status IN ('rejected', 'withdrawn', 'revoked', 'expired', 'failed')
           AND s.storage_object_key IS NOT NULL
           AND c.withdrawn_at IS NOT NULL
      ) THEN
        INSERT INTO public.privacy_recovery_operator_requeue_audit
          (target_type, target_id, from_status, to_status, from_attempts, to_attempts,
           actor, ticket_ref, reason)
        VALUES ('identity_l3_consent_retry', OLD.id, OLD.status, NEW.status,
                OLD.attempts, NEW.attempts, session_user,
                'consent-retry:' || OLD.id::text,
                'Retry after recorded L3 consent withdrawal');
      ELSE
        RAISE EXCEPTION 'L3 purge requeue requires operator audit or matching consent withdrawal'
          USING ERRCODE = '42501';
      END IF;
    END IF;
    IF NEW.attempts <> 0 OR NEW.lease_token IS NOT NULL OR NEW.lease_expires_at IS NOT NULL
       OR NEW.completed_at IS NOT NULL OR NEW.last_error_code IS NOT NULL
       OR NEW.id IS DISTINCT FROM OLD.id OR NEW.submission_id IS DISTINCT FROM OLD.submission_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'L3 purge requeue state is invalid' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$guard$;

DROP TRIGGER IF EXISTS privacy_recovery_outbox_requeue_guard ON public.privacy_recovery_ledger_outbox;
CREATE TRIGGER privacy_recovery_outbox_requeue_guard
  BEFORE UPDATE ON public.privacy_recovery_ledger_outbox
  FOR EACH ROW EXECUTE FUNCTION public.guard_privacy_recovery_outbox_requeue();
DROP TRIGGER IF EXISTS identity_l3_purge_requeue_guard ON public.identity_l3_media_purge_jobs;
CREATE TRIGGER identity_l3_purge_requeue_guard
  BEFORE UPDATE ON public.identity_l3_media_purge_jobs
  FOR EACH ROW EXECUTE FUNCTION public.guard_identity_l3_purge_requeue();

CREATE OR REPLACE FUNCTION public.requeue_privacy_recovery_ledger_outbox(
  p_event_id UUID, p_ticket_ref TEXT, p_reason TEXT
)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $requeue$
DECLARE v_status TEXT; v_attempts INTEGER;
BEGIN
  IF NOT pg_has_role(session_user, 'vow_privacy_recovery_operator', 'member')
     OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = session_user AND rolsuper)
     OR EXISTS (
       SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN ('privacy_recovery_ledger_outbox','identity_l3_media_purge_jobs',
                            'privacy_recovery_operator_requeue_audit')
          AND pg_has_role(session_user, c.relowner, 'MEMBER')
     ) THEN
    RAISE EXCEPTION 'dedicated non-owner privacy recovery operator login required' USING ERRCODE = '42501';
  END IF;
  IF p_event_id IS NULL OR p_ticket_ref IS NULL
     OR p_ticket_ref !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{2,127}$'
     OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 12 AND 500 THEN
    RAISE EXCEPTION 'operator requeue requires a valid target, ticket and reason' USING ERRCODE = '22023';
  END IF;
  SELECT status, attempts INTO v_status, v_attempts
    FROM public.privacy_recovery_ledger_outbox WHERE event_id = p_event_id FOR UPDATE;
  IF NOT FOUND OR v_status <> 'dead' THEN
    RAISE EXCEPTION 'ledger outbox target is not dead' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.privacy_recovery_operator_requeue_audit
    (target_type,target_id,from_status,to_status,from_attempts,to_attempts,actor,ticket_ref,reason)
  VALUES ('ledger_outbox',p_event_id,'dead','pending',v_attempts,0,session_user,p_ticket_ref,btrim(p_reason));
  UPDATE public.privacy_recovery_ledger_outbox
     SET status='pending', attempts=0, next_attempt_at=statement_timestamp(),
         lease_token=NULL, lease_expires_at=NULL, ledger_sequence=NULL, acknowledged_at=NULL,
         last_error_code=NULL, updated_at=statement_timestamp()
   WHERE event_id=p_event_id AND status='dead';
  IF NOT FOUND THEN RAISE EXCEPTION 'ledger outbox state changed during requeue' USING ERRCODE = '40001'; END IF;
  RETURN p_event_id;
END;
$requeue$;

CREATE OR REPLACE FUNCTION public.requeue_identity_l3_media_purge_job(
  p_job_id UUID, p_ticket_ref TEXT, p_reason TEXT
)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $requeue$
DECLARE v_user_id UUID; v_status TEXT; v_attempts INTEGER; v_submission_status TEXT; v_storage_object_key TEXT;
BEGIN
  IF NOT pg_has_role(session_user, 'vow_privacy_recovery_operator', 'member')
     OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = session_user AND rolsuper)
     OR EXISTS (
       SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN ('privacy_recovery_ledger_outbox','identity_l3_media_purge_jobs',
                            'privacy_recovery_operator_requeue_audit')
          AND pg_has_role(session_user, c.relowner, 'MEMBER')
     ) THEN
    RAISE EXCEPTION 'dedicated non-owner privacy recovery operator login required' USING ERRCODE = '42501';
  END IF;
  IF p_job_id IS NULL OR p_ticket_ref IS NULL
     OR p_ticket_ref !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{2,127}$'
     OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 12 AND 500 THEN
    RAISE EXCEPTION 'operator requeue requires a valid target, ticket and reason' USING ERRCODE = '22023';
  END IF;
  SELECT user_id INTO v_user_id
    FROM public.identity_l3_media_purge_jobs WHERE id=p_job_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'L3 purge target does not exist' USING ERRCODE = 'P0002'; END IF;

  -- Same transaction-scoped account-safety lock used by uploads and purge workers.
  PERFORM pg_advisory_xact_lock(hashtext('gift-safety-user:' || v_user_id::text));
  SELECT j.status,j.attempts,s.status,s.storage_object_key INTO v_status,v_attempts,v_submission_status,v_storage_object_key
    FROM public.identity_l3_media_purge_jobs j
    JOIN public.identity_l3_submissions s ON s.id=j.submission_id AND s.user_id=j.user_id
   WHERE j.id=p_job_id FOR UPDATE OF j,s;
  IF NOT FOUND OR v_status <> 'failed' OR v_storage_object_key IS NULL
     OR v_submission_status NOT IN ('rejected','withdrawn','revoked','expired','failed') THEN
    RAISE EXCEPTION 'L3 purge target is not a failed job for a terminal submission' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.privacy_recovery_operator_requeue_audit
    (target_type,target_id,from_status,to_status,from_attempts,to_attempts,actor,ticket_ref,reason)
  VALUES ('identity_l3_purge',p_job_id,'failed','queued',v_attempts,0,session_user,p_ticket_ref,btrim(p_reason));
  UPDATE public.identity_l3_media_purge_jobs
     SET status='queued', attempts=0, next_attempt_at=statement_timestamp(),
         lease_token=NULL, lease_expires_at=NULL, completed_at=NULL,
         last_error_code=NULL, updated_at=statement_timestamp()
   WHERE id=p_job_id AND status='failed';
  IF NOT FOUND THEN RAISE EXCEPTION 'L3 purge state changed during requeue' USING ERRCODE = '40001'; END IF;
  RETURN p_job_id;
END;
$requeue$;

-- The executor is a non-login function owner with only the table privileges needed
-- for these two procedures. It is never granted to a runtime or operator login.
GRANT USAGE, CREATE ON SCHEMA public TO vow_privacy_recovery_requeue_executor;
GRANT SELECT, UPDATE ON public.privacy_recovery_ledger_outbox,
  public.identity_l3_media_purge_jobs TO vow_privacy_recovery_requeue_executor;
GRANT SELECT ON public.identity_l3_submissions, public.identity_l3_consents,
  public.identity_l3_consent_events, public.privacy_recovery_operator_requeue_audit
  TO vow_privacy_recovery_requeue_executor;
GRANT INSERT ON public.privacy_recovery_operator_requeue_audit TO vow_privacy_recovery_requeue_executor;
GRANT vow_privacy_recovery_requeue_executor TO CURRENT_USER;

ALTER FUNCTION public.guard_privacy_recovery_outbox_requeue() OWNER TO vow_privacy_recovery_requeue_executor;
ALTER FUNCTION public.guard_identity_l3_purge_requeue() OWNER TO vow_privacy_recovery_requeue_executor;
ALTER FUNCTION public.requeue_privacy_recovery_ledger_outbox(UUID,TEXT,TEXT) OWNER TO vow_privacy_recovery_requeue_executor;
ALTER FUNCTION public.requeue_identity_l3_media_purge_job(UUID,TEXT,TEXT) OWNER TO vow_privacy_recovery_requeue_executor;

REVOKE CREATE ON SCHEMA public FROM vow_privacy_recovery_requeue_executor;
REVOKE vow_privacy_recovery_requeue_executor FROM CURRENT_USER;
REVOKE ALL ON public.privacy_recovery_operator_requeue_audit FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_privacy_recovery_outbox_requeue() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_identity_l3_purge_requeue() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.requeue_privacy_recovery_ledger_outbox(UUID,TEXT,TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.requeue_identity_l3_media_purge_job(UUID,TEXT,TEXT) FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO vow_privacy_recovery_operator;
GRANT SELECT ON public.privacy_recovery_operator_requeue_audit TO vow_privacy_recovery_operator;
GRANT EXECUTE ON FUNCTION public.requeue_privacy_recovery_ledger_outbox(UUID,TEXT,TEXT)
  TO vow_privacy_recovery_operator;
GRANT EXECUTE ON FUNCTION public.requeue_identity_l3_media_purge_job(UUID,TEXT,TEXT)
  TO vow_privacy_recovery_operator;

COMMENT ON TABLE public.privacy_recovery_operator_requeue_audit IS
  'Append-only operator audit for explicit requeue of terminal Ledger outbox and L3 media purge jobs. Event payloads and purge obligation identities remain unchanged.';
