-- The broad DML-only runtime grant from migration 271 also covered this
-- operator audit table. Runtime code must not be able to forge operator audit
-- entries or inspect ticket/reason fields. SECURITY DEFINER requeue functions
-- owned by vow_privacy_recovery_requeue_executor retain their narrow INSERT
-- capability; the operator role retains SELECT only.
REVOKE ALL PRIVILEGES ON TABLE public.privacy_recovery_operator_requeue_audit
  FROM PUBLIC, vow_app_runtime;

DO $runtime_login$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vow_app_runtime_login') THEN
    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE public.privacy_recovery_operator_requeue_audit FROM vow_app_runtime_login';
  END IF;
END;
$runtime_login$;

DO $verify$
DECLARE
  audit_table REGCLASS := 'public.privacy_recovery_operator_requeue_audit'::regclass;
BEGIN
  IF has_table_privilege('vow_app_runtime', audit_table, 'SELECT')
     OR has_table_privilege('vow_app_runtime', audit_table, 'INSERT')
     OR has_table_privilege('vow_app_runtime', audit_table, 'UPDATE')
     OR has_table_privilege('vow_app_runtime', audit_table, 'DELETE')
     OR has_table_privilege('vow_app_runtime', audit_table, 'TRUNCATE')
     OR has_table_privilege('vow_app_runtime', audit_table, 'REFERENCES')
     OR has_table_privilege('vow_app_runtime', audit_table, 'TRIGGER')
     OR has_any_column_privilege('vow_app_runtime', audit_table, 'SELECT')
     OR has_any_column_privilege('vow_app_runtime', audit_table, 'INSERT')
     OR has_any_column_privilege('vow_app_runtime', audit_table, 'UPDATE') THEN
    RAISE EXCEPTION 'vow_app_runtime must not access the operator requeue audit directly';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vow_app_runtime_login') THEN
    IF has_table_privilege('vow_app_runtime_login', audit_table, 'SELECT')
       OR has_table_privilege('vow_app_runtime_login', audit_table, 'INSERT')
       OR has_table_privilege('vow_app_runtime_login', audit_table, 'UPDATE')
       OR has_table_privilege('vow_app_runtime_login', audit_table, 'DELETE')
       OR has_table_privilege('vow_app_runtime_login', audit_table, 'TRUNCATE')
       OR has_table_privilege('vow_app_runtime_login', audit_table, 'REFERENCES')
       OR has_table_privilege('vow_app_runtime_login', audit_table, 'TRIGGER')
       OR has_any_column_privilege('vow_app_runtime_login', audit_table, 'SELECT')
       OR has_any_column_privilege('vow_app_runtime_login', audit_table, 'INSERT')
       OR has_any_column_privilege('vow_app_runtime_login', audit_table, 'UPDATE') THEN
      RAISE EXCEPTION 'vow_app_runtime_login must not access the operator requeue audit directly';
    END IF;
  END IF;
END;
$verify$;

COMMENT ON TABLE public.privacy_recovery_operator_requeue_audit IS
  'Append-only operator audit for explicit requeue of terminal Ledger outbox and L3 media purge jobs. Runtime roles cannot read or write this table; controlled SECURITY DEFINER functions append records.';
