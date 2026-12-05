-- Revalidate the actual LOGIN used by API/workers, not only its NOLOGIN group.
-- A later GRANT to vow_app_runtime_login could otherwise add privileges that
-- are invisible when checking effective privileges of vow_app_runtime itself.
DO $runtime_login_boundary$
DECLARE
  runtime_oid oid;
  login_oid oid;
BEGIN
  SELECT oid INTO runtime_oid FROM pg_roles WHERE rolname = 'vow_app_runtime';
  SELECT oid INTO login_oid FROM pg_roles WHERE rolname = 'vow_app_runtime_login';

  -- Provisioning is intentionally a separate operator step after migrations.
  -- When the login exists, however, every migration revalidates its full boundary.
  IF login_oid IS NULL THEN
    RAISE NOTICE 'vow_app_runtime_login is not provisioned yet; runtime login boundary check deferred';
    RETURN;
  END IF;

  IF runtime_oid IS NULL THEN
    RAISE EXCEPTION 'vow_app_runtime group is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_roles
     WHERE oid = login_oid
       AND rolcanlogin
       AND NOT rolsuper
       AND NOT rolcreatedb
       AND NOT rolcreaterole
       AND NOT rolreplication
       AND NOT rolbypassrls
       AND rolinherit
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime_login has unsafe role attributes';
  END IF;

  -- The login must inherit exactly the DML-only runtime group and no other
  -- role. It must not itself be granted to another role.
  IF (
    SELECT count(*)
      FROM pg_auth_members
     WHERE member = login_oid
  ) <> 1 OR NOT EXISTS (
    SELECT 1
      FROM pg_auth_members
     WHERE member = login_oid
       AND roleid = runtime_oid
       AND NOT admin_option
       AND inherit_option
       AND NOT set_option
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime_login has an unexpected role membership';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = login_oid) THEN
    RAISE EXCEPTION 'vow_app_runtime_login is granted to another role';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_class c
     WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
       AND pg_has_role(login_oid, c.relowner, 'MEMBER')
  ) OR EXISTS (
    SELECT 1 FROM pg_namespace n
     WHERE pg_has_role(login_oid, n.nspowner, 'MEMBER')
  ) OR EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE pg_has_role(login_oid, p.proowner, 'MEMBER')
  ) OR EXISTS (
    SELECT 1 FROM pg_type t
     WHERE pg_has_role(login_oid, t.typowner, 'MEMBER')
  ) OR EXISTS (
    SELECT 1 FROM pg_database d
     WHERE pg_has_role(login_oid, d.datdba, 'MEMBER')
  ) OR EXISTS (
    SELECT 1 FROM pg_largeobject_metadata lom
     WHERE pg_has_role(login_oid, lom.lomowner, 'MEMBER')
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime_login inherits database object ownership';
  END IF;

  IF has_database_privilege(login_oid, current_database(), 'CREATE')
     OR has_database_privilege(login_oid, current_database(), 'TEMP') THEN
    RAISE EXCEPTION 'vow_app_runtime_login has database CREATE or TEMP privilege';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_namespace n
     WHERE n.nspname <> 'information_schema'
       AND n.nspname NOT LIKE 'pg_%'
       AND has_schema_privilege(login_oid, n.oid, 'CREATE')
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime_login has schema CREATE privilege';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname <> 'information_schema'
       AND n.nspname NOT LIKE 'pg_%'
       AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
       AND (
         has_table_privilege(login_oid, c.oid, 'TRUNCATE')
         OR has_table_privilege(login_oid, c.oid, 'REFERENCES')
         OR has_table_privilege(login_oid, c.oid, 'TRIGGER')
       )
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime_login has non-DML table privileges';
  END IF;

  -- Inspect ACL entries only on sequence catalog rows. Do not call
  -- a scalar sequence-privilege function in a planner-filtered catalog scan: PostgreSQL
  -- may evaluate it for a non-sequence OID before applying relkind = 'S'.
  IF EXISTS (
    SELECT 1
      FROM pg_class c
      CROSS JOIN LATERAL aclexplode(
        COALESCE(c.relacl, acldefault('S', c.relowner))
      ) acl
     WHERE c.relkind = 'S'
       AND acl.grantee IN (login_oid, runtime_oid, 0::oid)
       AND acl.privilege_type = 'UPDATE'
  ) OR EXISTS (
    SELECT 1
      FROM pg_default_acl d
      CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
     WHERE d.defaclobjtype = 'S'
       AND acl.grantee IN (login_oid, runtime_oid, 0::oid)
       AND acl.privilege_type = 'UPDATE'
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime_login has effective sequence UPDATE privilege';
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
       AND has_function_privilege(login_oid, p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime_login has application function EXECUTE privilege';
  END IF;
END;
$runtime_login_boundary$;
