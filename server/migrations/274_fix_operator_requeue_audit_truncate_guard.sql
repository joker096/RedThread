-- The original trigger function returned NULL for every statement-level trigger,
-- which accidentally allowed BEFORE TRUNCATE to succeed. This replacement is
-- intentionally unconditional: row-level UPDATE/DELETE and statement-level
-- TRUNCATE must all fail for the immutable operator audit.
CREATE OR REPLACE FUNCTION public.prevent_privacy_recovery_requeue_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $audit$
BEGIN
  RAISE EXCEPTION 'privacy recovery operator audit is append-only'
    USING ERRCODE = '55000';
END;
$audit$;

COMMENT ON FUNCTION public.prevent_privacy_recovery_requeue_audit_mutation() IS
  'Rejects UPDATE, DELETE and TRUNCATE against the append-only privacy recovery operator requeue audit.';
