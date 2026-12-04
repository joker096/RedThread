\set ON_ERROR_STOP on

\if :{?worker_login}
\else
  \echo 'Set worker_login to vow_didit_erasure_worker_login'
  \quit 2
\endif

SELECT CASE WHEN :'worker_login' = 'vow_didit_erasure_worker_login' THEN 'true' ELSE 'false' END AS worker_login_valid
\gset
\if :worker_login_valid
\else
  \echo 'Didit erasure worker login must use the fixed vow_didit_erasure_worker_login name'
  \quit 2
\endif

SELECT CASE
         WHEN EXISTS (
           SELECT 1 FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker'
             AND rolcanlogin = false AND rolsuper = false AND rolcreatedb = false
             AND rolcreaterole = false AND rolreplication = false AND rolbypassrls = false
             AND rolinherit = false
         )
          AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'worker_login')
         THEN 'true' ELSE 'false'
       END AS provisioning_preconditions_met
\gset
\if :provisioning_preconditions_met
\else
  \echo 'Didit erasure worker group missing/unsafe or worker login already exists'
  \quit 2
\endif

BEGIN;
CREATE ROLE vow_didit_erasure_worker_login LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
\password vow_didit_erasure_worker_login
SELECT format('GRANT CONNECT ON DATABASE %I TO vow_didit_erasure_worker_login', current_database())
\gexec
GRANT vow_didit_erasure_worker TO vow_didit_erasure_worker_login
  WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;

SELECT CASE
         WHEN (SELECT count(*) = 1 AND bool_and(parent.rolname = 'vow_didit_erasure_worker'
                       AND NOT m.admin_option AND m.inherit_option AND NOT m.set_option)
                 FROM pg_auth_members m JOIN pg_roles parent ON parent.oid = m.roleid
                WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker_login'))
          AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker_login'
                           AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolcanlogin OR NOT rolinherit))
          AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = (SELECT oid FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker_login'))
          AND NOT EXISTS (SELECT 1 FROM pg_class c
                           WHERE c.relkind IN ('r','p','v','m','S','f')
                             AND pg_has_role((SELECT oid FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker_login'), c.relowner, 'MEMBER'))
          AND NOT EXISTS (SELECT 1 FROM pg_namespace n
                           WHERE pg_has_role((SELECT oid FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker_login'), n.nspowner, 'MEMBER'))
          AND NOT EXISTS (SELECT 1 FROM pg_proc p
                           WHERE pg_has_role((SELECT oid FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker_login'), p.proowner, 'MEMBER'))
          AND NOT EXISTS (SELECT 1 FROM pg_database d
                           WHERE pg_has_role((SELECT oid FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker_login'), d.datdba, 'MEMBER'))
          AND NOT has_database_privilege('vow_didit_erasure_worker_login', current_database(), 'CREATE')
          AND NOT has_database_privilege('vow_didit_erasure_worker_login', current_database(), 'TEMP')
          AND NOT EXISTS (SELECT 1 FROM pg_namespace n
                           WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_%'
                             AND has_schema_privilege('vow_didit_erasure_worker_login', n.oid, 'CREATE'))
          AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                           WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_%'
                             AND c.relkind IN ('r','p','v','m','f')
                             AND (has_table_privilege('vow_didit_erasure_worker_login', c.oid, 'DELETE')
                               OR has_table_privilege('vow_didit_erasure_worker_login', c.oid, 'TRUNCATE')
                               OR has_table_privilege('vow_didit_erasure_worker_login', c.oid, 'REFERENCES')
                               OR has_table_privilege('vow_didit_erasure_worker_login', c.oid, 'TRIGGER')))
          AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                           WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_%'
                             AND c.relkind IN ('r','p','v','m','f')
                             AND has_table_privilege('vow_didit_erasure_worker_login', c.oid, 'SELECT')
                             AND c.relname NOT IN ('identity_verification_erasure_jobs',
                               'identity_verification_erasure_session_receipts',
                               'identity_verification_erasure_user_receipts',
                               'didit_erasure_reservation_gate'))
          AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                           WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_%'
                             AND c.relkind IN ('r','p','v','m','f')
                             AND has_table_privilege('vow_didit_erasure_worker_login', c.oid, 'INSERT')
                             AND c.relname NOT IN ('identity_verification_erasure_session_receipts',
                               'identity_verification_erasure_user_receipts'))
          AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                           WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_%'
                             AND c.relkind IN ('r','p','v','m','f')
                             AND has_table_privilege('vow_didit_erasure_worker_login', c.oid, 'UPDATE')
                             AND c.relname NOT IN ('identity_verification_erasure_jobs',
                               'identity_verification_erasure_session_receipts'))
          AND NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                           WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_%'
                             AND has_function_privilege('vow_didit_erasure_worker_login', p.oid, 'EXECUTE'))
          AND NOT EXISTS (SELECT 1 FROM pg_class c
                           CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('S', c.relowner))) acl
                          WHERE c.relkind = 'S'
                            AND acl.grantee IN (
                              (SELECT oid FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker_login'),
                              (SELECT oid FROM pg_roles WHERE rolname = 'vow_didit_erasure_worker'),
                              0::oid
                            )
                            AND acl.privilege_type = 'UPDATE')
         THEN 'true' ELSE 'false'
       END AS worker_login_boundary_valid
\gset
\if :worker_login_boundary_valid
  \echo 'Dedicated least-privilege Didit erasure worker login provisioned and verified.'
\else
  \echo 'Didit erasure worker login boundary verification failed. Revoke membership and drop the login; do not use it.'
  \quit 3
\endif
COMMIT;
