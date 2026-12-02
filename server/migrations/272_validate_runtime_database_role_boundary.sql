-- Runtime receives DML privileges only. PostgreSQL grants TEMP to PUBLIC on a
-- newly created database by default; role-level ACLs cannot deny that inherited
-- privilege, so remove the database-wide PUBLIC grant before validating runtime.
DO $database_acl$
BEGIN
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
END;
$database_acl$;

-- Function EXECUTE is PUBLIC by default too. Runtime must not inherit it for
-- application-schema functions, so remove existing PUBLIC grants before the
-- effective-privilege assertions below.
DO $function_acl$
DECLARE
  schema_name text;
BEGIN
  FOR schema_name IN
    SELECT nspname FROM pg_namespace
     WHERE nspname <> 'information_schema' AND nspname NOT LIKE 'pg_%'
  LOOP
    EXECUTE format('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA %I FROM PUBLIC', schema_name);
  END LOOP;
END;
$function_acl$;

-- Future functions created by the migration owner must not regain PUBLIC EXECUTE.
DO $function_defaults$
BEGIN
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC',
    current_user
  );
END;
$function_defaults$;

-- A pre-existing role must not smuggle in ownership, inherited memberships or
-- privileges outside the reviewed DML boundary. The only permitted member is
-- the dedicated runtime login, with a non-admin, non-SET, inheriting membership.
DO $boundary$
DECLARE
  runtime_oid oid;
BEGIN
  SELECT oid INTO runtime_oid FROM pg_roles WHERE rolname = 'vow_app_runtime';
  IF runtime_oid IS NULL THEN
    RAISE EXCEPTION 'vow_app_runtime role is missing';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_auth_members m
      JOIN pg_roles member_role ON member_role.oid = m.member
     WHERE m.member = runtime_oid
        OR (m.roleid = runtime_oid AND NOT (
          member_role.rolname = 'vow_app_runtime_login'
          AND NOT m.admin_option
          AND m.inherit_option
          AND NOT m.set_option
        ))
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime has an unexpected role membership';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_class WHERE relowner = runtime_oid)
     OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner = runtime_oid)
     OR EXISTS (SELECT 1 FROM pg_proc WHERE proowner = runtime_oid)
     OR EXISTS (SELECT 1 FROM pg_type WHERE typowner = runtime_oid)
     OR EXISTS (SELECT 1 FROM pg_database WHERE datdba = runtime_oid)
     OR EXISTS (SELECT 1 FROM pg_largeobject_metadata WHERE lomowner = runtime_oid) THEN
    RAISE EXCEPTION 'vow_app_runtime must not own database objects';
  END IF;

  IF has_database_privilege(runtime_oid, current_database(), 'CREATE')
     OR has_database_privilege(runtime_oid, current_database(), 'TEMP') THEN
    RAISE EXCEPTION 'vow_app_runtime has unexpected database CREATE or TEMP privilege';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_namespace n
     WHERE n.nspname <> 'information_schema'
       AND n.nspname NOT LIKE 'pg_%'
       AND has_schema_privilege(runtime_oid, n.oid, 'CREATE')
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime has schema CREATE privilege';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
       AND (
         has_table_privilege(runtime_oid, c.oid, 'TRUNCATE')
         OR has_table_privilege(runtime_oid, c.oid, 'REFERENCES')
         OR has_table_privilege(runtime_oid, c.oid, 'TRIGGER')
       )
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime has non-DML table privileges';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_class c
      CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('S', c.relowner))) acl
     WHERE c.relkind = 'S'
       AND acl.grantee IN (runtime_oid, 0::oid)
       AND acl.privilege_type = 'UPDATE'
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime has sequence UPDATE privilege';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(p.proacl) acl
     WHERE acl.grantee = runtime_oid
       AND acl.privilege_type = 'EXECUTE'
       AND p.oid NOT IN (
         to_regprocedure('public.identity_l3_current_decision(uuid)'),
         to_regprocedure('public.identity_l3_has_active_approval(uuid)')
       )
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime has unexpected direct function EXECUTE grants';
  END IF;

  -- No application-schema function may be executable by runtime through a
  -- direct grant, PUBLIC, or inherited membership. Check effective privileges,
  -- not just entries naming the runtime role in pg_proc.proacl.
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
       AND has_function_privilege(runtime_oid, p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime has effective function EXECUTE privilege';
  END IF;

  -- SECURITY DEFINER routines are sensitive even outside public; reject any
  -- effective access through PUBLIC or another privilege path in user schemas.
  IF EXISTS (
    SELECT 1
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname <> 'information_schema'
       AND n.nspname NOT LIKE 'pg_%'
       AND p.prosecdef
       AND has_function_privilege(runtime_oid, p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime can execute SECURITY DEFINER functions';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_default_acl d
      CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
     WHERE d.defaclrole = (SELECT oid FROM pg_roles WHERE rolname = current_user)
       AND d.defaclobjtype = 'f'
       AND acl.grantee = 0::oid
       AND acl.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'migration owner has schema-specific default function EXECUTE grants to PUBLIC';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_default_acl d
      CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
     WHERE acl.grantee = runtime_oid
       AND NOT (
         (d.defaclobjtype = 'r' AND acl.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE'))
         OR (d.defaclobjtype = 'S' AND acl.privilege_type IN ('USAGE', 'SELECT'))
       )
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime has unexpected default privileges';
  END IF;
END;
$boundary$;
