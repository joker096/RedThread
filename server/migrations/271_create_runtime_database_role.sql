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
