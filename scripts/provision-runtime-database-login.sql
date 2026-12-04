\set ON_ERROR_STOP on

\if :{?runtime_login}
\else
  \echo 'Set runtime_login to vow_app_runtime_login'
  \quit 2
\endif

SELECT CASE WHEN :'runtime_login' = 'vow_app_runtime_login' THEN 'true' ELSE 'false' END AS runtime_login_valid
\gset
\if :runtime_login_valid
\else
  \echo 'Runtime login must use the fixed vow_app_runtime_login name'
  \quit 2
\endif

SELECT CASE
         WHEN EXISTS (
           SELECT 1 FROM pg_roles WHERE rolname = 'vow_app_runtime'
             AND rolcanlogin = false AND rolsuper = false AND rolcreatedb = false
             AND rolcreaterole = false AND rolreplication = false AND rolbypassrls = false
             AND rolinherit = false
         )
          AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'runtime_login')
         THEN 'true' ELSE 'false'
       END AS provisioning_preconditions_met
\gset
\if :provisioning_preconditions_met
\else
  \echo 'Runtime group missing/unsafe or runtime login already exists'
  \quit 2
\endif

BEGIN;
CREATE ROLE vow_app_runtime_login LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
\password vow_app_runtime_login
-- Resolve the database from this authenticated psql session. Do not depend on
-- an optional DBNAME variable that callers can accidentally omit or mismatch.
SELECT format('GRANT CONNECT ON DATABASE %I TO vow_app_runtime_login', current_database())
\gexec
GRANT vow_app_runtime TO vow_app_runtime_login WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;

SELECT CASE
         WHEN (SELECT count(*) = 1 AND bool_and(parent.rolname = 'vow_app_runtime'
                       AND NOT m.admin_option AND m.inherit_option AND NOT m.set_option)
                 FROM pg_auth_members m JOIN pg_roles parent ON parent.oid = m.roleid
                WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime_login'))
          AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vow_app_runtime_login'
                           AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolcanlogin OR NOT rolinherit))
          AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime_login'))
          AND NOT EXISTS (SELECT 1 FROM pg_class c
                           WHERE c.relkind IN ('r','p','v','m','S','f')
                             AND pg_has_role((SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime_login'), c.relowner, 'MEMBER'))
          AND NOT EXISTS (SELECT 1 FROM pg_largeobject_metadata lom
                           WHERE pg_has_role((SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime_login'), lom.lomowner, 'MEMBER'))
          AND NOT EXISTS (SELECT 1 FROM pg_namespace n
                           WHERE pg_has_role((SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime_login'), n.nspowner, 'MEMBER'))
          AND NOT EXISTS (SELECT 1 FROM pg_proc p
                           WHERE pg_has_role((SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime_login'), p.proowner, 'MEMBER'))
          AND NOT EXISTS (SELECT 1 FROM pg_type t
                           WHERE pg_has_role((SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime_login'), t.typowner, 'MEMBER'))
          AND NOT EXISTS (SELECT 1 FROM pg_database d
                           WHERE pg_has_role((SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime_login'), d.datdba, 'MEMBER'))
          AND NOT has_database_privilege('vow_app_runtime_login', current_database(), 'CREATE')
          AND NOT has_database_privilege('vow_app_runtime_login', current_database(), 'TEMP')
          AND NOT EXISTS (SELECT 1 FROM pg_namespace n
                           WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_%'
                             AND has_schema_privilege('vow_app_runtime_login', n.oid, 'CREATE'))
          AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                           WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_%'
                             AND c.relkind IN ('r','p','v','m','f')
                             AND (has_table_privilege('vow_app_runtime_login', c.oid, 'TRUNCATE')
                               OR has_table_privilege('vow_app_runtime_login', c.oid, 'REFERENCES')
                               OR has_table_privilege('vow_app_runtime_login', c.oid, 'TRIGGER')))
          AND NOT has_table_privilege('vow_app_runtime_login',
                'public.identity_verification_session_reservations', 'DELETE')
          AND NOT has_table_privilege('vow_app_runtime_login',
                'public.identity_verification_erasure_jobs', 'DELETE')
          AND NOT has_table_privilege('vow_app_runtime_login',
                'public.didit_erasure_reservation_gate', 'SELECT')
          AND NOT has_table_privilege('vow_app_runtime_login',
                'public.didit_erasure_created_session_locators', 'SELECT')
          AND NOT has_table_privilege('vow_app_runtime_login',
                'public.identity_verification_session_reservations', 'TRUNCATE')
          AND has_column_privilege('vow_app_runtime_login',
                'public.identity_verification_session_reservations', 'status', 'UPDATE')
          AND has_column_privilege('vow_app_runtime_login',
                'public.identity_verification_session_reservations', 'provider_session_id', 'UPDATE')
          AND has_column_privilege('vow_app_runtime_login',
                'public.identity_verification_session_reservations', 'resolved_at', 'UPDATE')
          AND has_column_privilege('vow_app_runtime_login',
                'public.identity_verification_session_reservations', 'provider_confirmed_at', 'UPDATE')
          AND NOT has_column_privilege('vow_app_runtime_login',
                'public.identity_verification_session_reservations', 'user_id', 'UPDATE')
          AND NOT has_column_privilege('vow_app_runtime_login',
                'public.identity_verification_session_reservations', 'environment', 'UPDATE')
          AND NOT has_column_privilege('vow_app_runtime_login',
                'public.identity_verification_session_reservations', 'quota_month_start', 'UPDATE')
          AND NOT has_column_privilege('vow_app_runtime_login',
                'public.identity_verification_session_reservations', 'id', 'UPDATE')
          AND NOT has_column_privilege('vow_app_runtime_login',
                'public.identity_verification_session_reservations', 'created_at', 'UPDATE')
          AND NOT EXISTS (
            SELECT 1
              FROM pg_class c
              CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('S', c.relowner))) acl
             WHERE c.relkind = 'S'
               AND acl.grantee IN (
                 (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime_login'),
                 (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime'),
                 0::oid
               )
               AND acl.privilege_type = 'UPDATE'
          )
          AND NOT EXISTS (
            SELECT 1
              FROM pg_default_acl d
              CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
             WHERE d.defaclobjtype = 'S'
               AND acl.grantee IN (
                 (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime_login'),
                 (SELECT oid FROM pg_roles WHERE rolname = 'vow_app_runtime'),
                 0::oid
               )
               AND acl.privilege_type = 'UPDATE'
          )
          AND NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                           WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_%'
                             AND p.oid NOT IN (
                               to_regprocedure('public.identity_l3_current_decision(uuid)'),
                               to_regprocedure('public.identity_l3_has_active_approval(uuid)')
                             )
                             AND has_function_privilege('vow_app_runtime_login', p.oid, 'EXECUTE'))
          AND NOT EXISTS (SELECT 1 FROM pg_default_acl d
                           CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
                           WHERE d.defaclrole = (SELECT oid FROM pg_roles WHERE rolname = current_user)
                             AND d.defaclobjtype = 'f' AND acl.grantee = 0::oid
                             AND acl.privilege_type = 'EXECUTE')
         THEN 'true' ELSE 'false'
       END AS runtime_login_boundary_valid
\gset
\if :runtime_login_boundary_valid
  \echo 'Dedicated DML-only runtime login provisioned and verified.'
\else
  \echo 'Runtime login boundary verification failed. Revoke membership and drop the login; do not use it.'
  \quit 3
\endif
COMMIT;
