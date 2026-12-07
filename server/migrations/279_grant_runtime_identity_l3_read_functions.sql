-- The API uses these two SECURITY INVOKER read functions in profile and
-- identity-eligibility queries. Grant only these reviewed entry points; the
-- runtime role remains unable to execute SECURITY DEFINER or other app routines.
DO $preflight$
DECLARE
  decision_function oid := to_regprocedure('public.identity_l3_current_decision(uuid)');
  approval_function oid := to_regprocedure('public.identity_l3_has_active_approval(uuid)');
BEGIN
  IF decision_function IS NULL OR approval_function IS NULL THEN
    RAISE EXCEPTION 'runtime_identity_l3_read_functions_missing';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc
     WHERE oid IN (decision_function, approval_function)
       AND prosecdef
  ) THEN
    RAISE EXCEPTION 'runtime_identity_l3_read_function_must_not_be_security_definer';
  END IF;
END;
$preflight$;

GRANT EXECUTE ON FUNCTION public.identity_l3_current_decision(UUID) TO vow_app_runtime;
GRANT EXECUTE ON FUNCTION public.identity_l3_has_active_approval(UUID) TO vow_app_runtime;

DO $verify$
DECLARE
  runtime_oid oid := (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime');
  login_oid oid := (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime_login');
BEGIN
  IF runtime_oid IS NULL THEN
    RAISE EXCEPTION 'vow_app_runtime role is missing';
  END IF;

  IF NOT has_function_privilege(runtime_oid, 'public.identity_l3_current_decision(uuid)', 'EXECUTE')
     OR NOT has_function_privilege(runtime_oid, 'public.identity_l3_has_active_approval(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'runtime_identity_l3_read_function_grant_missing';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname <> 'information_schema'
       AND n.nspname NOT LIKE 'pg_%'
       AND p.oid NOT IN (
         to_regprocedure('public.identity_l3_current_decision(uuid)'),
         to_regprocedure('public.identity_l3_has_active_approval(uuid)')
       )
       AND (has_function_privilege(runtime_oid, p.oid, 'EXECUTE')
            OR (login_oid IS NOT NULL AND has_function_privilege(login_oid, p.oid, 'EXECUTE')))
  ) THEN
    RAISE EXCEPTION 'runtime_has_unreviewed_application_function_execute';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname <> 'information_schema'
       AND n.nspname NOT LIKE 'pg_%'
       AND p.prosecdef
       AND (has_function_privilege(runtime_oid, p.oid, 'EXECUTE')
            OR (login_oid IS NOT NULL AND has_function_privilege(login_oid, p.oid, 'EXECUTE')))
  ) THEN
    RAISE EXCEPTION 'runtime_can_execute_security_definer_function';
  END IF;

  IF login_oid IS NOT NULL AND (
       NOT has_function_privilege(login_oid, 'public.identity_l3_current_decision(uuid)', 'EXECUTE')
       OR NOT has_function_privilege(login_oid, 'public.identity_l3_has_active_approval(uuid)', 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'runtime_login_identity_l3_read_function_grant_missing';
  END IF;
END;
$verify$;
