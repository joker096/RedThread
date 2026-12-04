-- Durable Didit erasure obligations survive deletion of the local account row.
-- vendor_data is the opaque Vow account UUID already sent to Didit; no identity
-- documents, biometric data, names, email addresses or provider payloads are stored.
CREATE TABLE identity_verification_erasure_jobs (
  vendor_data UUID PRIMARY KEY,
  instruction_id TEXT NOT NULL UNIQUE
    CHECK (length(instruction_id) BETWEEN 1 AND 255),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'completed', 'review')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  deletion_generation INTEGER NOT NULL DEFAULT 1 CHECK (deletion_generation > 0),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ,
  sessions_deleted INTEGER NOT NULL DEFAULT 0 CHECK (sessions_deleted >= 0),
  last_error_code TEXT CHECK (last_error_code IS NULL OR last_error_code ~ '^[a-z0-9_]{1,96}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  completed_at TIMESTAMPTZ,
  CHECK (
    (status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR
    (status <> 'processing' AND lease_token IS NULL AND lease_expires_at IS NULL)
  ),
  CHECK (
    (status = 'completed' AND completed_at IS NOT NULL)
    OR
    (status <> 'completed' AND completed_at IS NULL)
  )
);

CREATE INDEX identity_verification_erasure_jobs_ready_idx
  ON identity_verification_erasure_jobs(next_attempt_at, created_at)
  WHERE status IN ('queued', 'processing');

CREATE OR REPLACE FUNCTION guard_identity_verification_erasure_job()
RETURNS trigger LANGUAGE plpgsql
AS $didit_erasure_job$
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
  IF OLD.status = 'review' AND NEW.status <> 'review' THEN
    RAISE EXCEPTION 'Didit erasure review requires operator reconciliation'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$didit_erasure_job$;

CREATE TRIGGER identity_verification_erasure_jobs_guard
  BEFORE UPDATE OR DELETE ON identity_verification_erasure_jobs
  FOR EACH ROW EXECUTE FUNCTION guard_identity_verification_erasure_job();

CREATE OR REPLACE FUNCTION prevent_identity_verification_erasure_jobs_truncate()
RETURNS trigger LANGUAGE plpgsql
AS $didit_erasure_truncate$
BEGIN
  RAISE EXCEPTION 'Didit erasure obligations cannot be truncated'
    USING ERRCODE = '55000';
END;
$didit_erasure_truncate$;

CREATE TRIGGER identity_verification_erasure_jobs_no_truncate
  BEFORE TRUNCATE ON identity_verification_erasure_jobs
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_identity_verification_erasure_jobs_truncate();

GRANT SELECT, INSERT, UPDATE ON identity_verification_erasure_jobs TO vow_app_runtime;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON identity_verification_erasure_jobs FROM vow_app_runtime;

COMMENT ON TABLE identity_verification_erasure_jobs IS
  'Durable Didit privacy-erasure saga. Stores only the opaque vendor_data UUID, stable instruction ID, bounded retry/lease state, idempotency generation and non-PII receipts; intentionally has no FK to users so it survives account deletion.';
