\set ON_ERROR_STOP on

\if :{?operator_login}
\else
  \echo 'Set operator_login to a new vow_privacy_operator_* LOGIN role name'
  \quit 2
\endif

SELECT CASE
         WHEN :'operator_login' ~ '^vow_privacy_operator_[a-z0-9_]{1,40}$'
         THEN 'true' ELSE 'false'
       END AS operator_login_valid
\gset
\if :operator_login_valid
\else
  \echo 'Operator login must use the vow_privacy_operator_ prefix'
  \quit 2
\endif

-- Run as a trusted DBA only after migration 270 has created the NOLOGIN group.
-- This script never reuses or alters an existing login and never grants the
-- operator group to an application, worker, migration, or bootstrap role.
SELECT CASE
         WHEN EXISTS (
           SELECT 1 FROM pg_roles
            WHERE rolname = 'vow_privacy_recovery_operator'
              AND rolcanlogin = false AND rolsuper = false
              AND rolcreatedb = false AND rolcreaterole = false
              AND rolreplication = false AND rolbypassrls = false
              AND rolinherit = false
         )
          AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'operator_login')
         THEN 'true' ELSE 'false'
       END AS provisioning_preconditions_met
\gset
\if :provisioning_preconditions_met
\else
  \echo 'Operator group is missing/unsafe or the requested login already exists'
  \quit 2
\endif

BEGIN;

SELECT format(
  'CREATE ROLE %I LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
  :'operator_login'
)
\gexec

-- psql prompts twice; the password is not placed in SQL, shell history, or argv.
\password :operator_login

-- Grant CONNECT to the database selected by this authenticated psql session;
-- do not depend on a caller-supplied DBNAME variable.
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'operator_login')
\gexec
GRANT vow_privacy_recovery_operator TO :"operator_login"
  WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;

-- Fail unless this login has exactly the one intended membership, the group
-- has no other members, and the login owns none of the protected relations.
SELECT CASE
         WHEN (
           SELECT count(*) = 1
              AND bool_and(parent.rolname = 'vow_privacy_recovery_operator'
                           AND NOT m.admin_option
                           AND NOT m.inherit_option
                           AND m.set_option)
             FROM pg_auth_members m
             JOIN pg_roles parent ON parent.oid = m.roleid
            WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = :'operator_login')
         )
          AND NOT EXISTS (
            SELECT 1
              FROM pg_auth_members m
             WHERE m.roleid = (SELECT oid FROM pg_roles WHERE rolname = 'vow_privacy_recovery_operator')
               AND m.member <> (SELECT oid FROM pg_roles WHERE rolname = :'operator_login')
          )
          AND NOT EXISTS (
            SELECT 1
              FROM pg_auth_members m
             WHERE m.roleid = (SELECT oid FROM pg_roles WHERE rolname = :'operator_login')
          )
          AND NOT EXISTS (
            SELECT 1
              FROM pg_class c
             WHERE c.relkind IN ('r','p','v','m','S','f')
               AND c.relname IN (
                 'privacy_recovery_ledger_outbox',
                 'identity_l3_media_purge_jobs',
                 'identity_verification_erasure_jobs',
                 'identity_verification_session_reservations',
                 'identity_verification_erasure_session_receipts',
                 'identity_verification_erasure_user_receipts',
                 'privacy_recovery_operator_requeue_audit'
               )
               AND pg_has_role((SELECT oid FROM pg_roles WHERE rolname = :'operator_login'),
                               c.relowner, 'MEMBER')
          )
          AND NOT EXISTS (
            SELECT 1 FROM pg_roles
             WHERE rolname = :'operator_login'
               AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication
                    OR rolbypassrls OR rolinherit OR NOT rolcanlogin)
          )
          AND has_function_privilege('vow_privacy_recovery_operator',
                'public.requeue_identity_verification_erasure_job(uuid,text,text)', 'EXECUTE')
          AND has_function_privilege('vow_privacy_recovery_operator',
                'public.reconcile_didit_session_creation_reservations(uuid,text,text)', 'EXECUTE')
         THEN 'true' ELSE 'false'
       END AS operator_login_boundary_valid
\gset
\if :operator_login_boundary_valid
  \echo 'Dedicated privacy recovery operator login provisioned and verified.'
  COMMIT;
\else
  \echo 'Operator login boundary verification failed. Revoke membership and drop the login; do not use it.'
  \quit 3
\endif
