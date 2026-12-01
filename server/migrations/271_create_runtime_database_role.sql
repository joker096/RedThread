-- Separate the application runtime from the database bootstrap/migration owner.
-- Runtime is DML-only; migrations retain the owner connection.
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vow_app_runtime') THEN
    CREATE ROLE vow_app_runtime NOLOGIN NOINHERIT
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
     WHERE rolname = 'vow_app_runtime'
       AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime role has unsafe attributes';
  END IF;
END;
$roles$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO vow_app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO vow_app_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO vow_app_runtime;

DO $defaults$
DECLARE
  migration_owner TEXT := current_user;
BEGIN
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO vow_app_runtime',
    migration_owner
  );
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO vow_app_runtime',
    migration_owner
  );
END;
$defaults$;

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
    RAISE EXCEPTION 'vow_app_runtime has unexpected database privileges';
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
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind = 'S'
       AND has_sequence_privilege(runtime_oid, c.oid, 'UPDATE')
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime has sequence UPDATE privilege';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(p.proacl) acl
     WHERE acl.grantee = runtime_oid
       AND acl.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime has unexpected direct function EXECUTE grants';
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
