\set ON_ERROR_STOP on
\if :{?owner_role}
\else
  \echo 'Set owner_role to the dedicated vow_restore_owner_* NOLOGIN role'
  \quit 2
\endif

SELECT CASE WHEN :'owner_role' ~ '^vow_restore_owner_[A-Za-z0-9_]{1,40}$' THEN 'true' ELSE 'false' END AS owner_role_valid
\gset
\if :owner_role_valid
\else
  \echo 'Owner role must use the dedicated vow_restore_owner_ prefix'
  \quit 2
\endif

SET ROLE :"owner_role";
\if :{?replay_role}
\else
  \echo 'Set replay_role to a pre-created vow_restore_replay_* LOGIN role'
  \quit 2
\endif

SELECT CASE WHEN :'replay_role' ~ '^vow_restore_replay_[a-z0-9_]{1,36}$' THEN 'true' ELSE 'false' END AS replay_role_valid
\gset
\if :replay_role_valid
\else
  \echo 'Replay role must use the dedicated vow_restore_replay_ prefix'
  \quit 2
\endif

-- Run after restoring and migrating the disposable staging database, connected
-- as its NOLOGIN owner role (SET ROLE vow_restore_owner_*). The replay login
-- must be pre-created by the database administrator, have no role memberships,
-- and have no privileges other than these grants and ordinary SELECT access.
-- Normalize any prior direct grants before applying the reviewed allowlist.
-- Memberships and PUBLIC-derived grants are not hidden by these revocations;
-- the runtime guard independently rejects both.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM :"replay_role";
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM :"replay_role";
REVOKE ALL PRIVILEGES ON SCHEMA public FROM :"replay_role";
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'replay_role')
UNION ALL
SELECT format('REVOKE CREATE, TEMPORARY ON DATABASE %I FROM %I', current_database(), :'replay_role')
\gexec

GRANT USAGE ON SCHEMA public TO :"replay_role";

-- PostgreSQL grants EXECUTE on new functions to PUBLIC by default. Remove
-- that inherited capability from every SECURITY DEFINER function in the
-- disposable staging database; otherwise the replay target guard must reject
-- the role even when no explicit grant was made to it.
SELECT format(
  CASE WHEN p.prokind = 'p'
       THEN 'REVOKE EXECUTE ON PROCEDURE %I.%I(%s) FROM PUBLIC, %I'
       ELSE 'REVOKE EXECUTE ON FUNCTION %I.%I(%s) FROM PUBLIC, %I'
  END,
  n.nspname,
  p.proname,
  pg_get_function_identity_arguments(p.oid),
  :'replay_role'
)
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname <> 'information_schema'
   AND n.nspname NOT LIKE 'pg_%'
   AND p.prosecdef
   AND p.prokind IN ('f', 'p')
   AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
\gexec

GRANT SELECT ON TABLE
  public.privacy_recovery_events,
  public.privacy_recovery_ledger_intents,
  public.privacy_recovery_ledger_outbox,
  public.privacy_recovery_operations,
  public.privacy_recovery_replay_receipts,
  public.privacy_recovery_replay_effects,
  public.privacy_recovery_replay_purge_obligations,
  public.privacy_recovery_replay_purge_completions,
  public.private_photo_purge_queue,
  public.private_voice_intro_purge_queue,
  public.users,
  public.matches,
  public.user_blocks,
  public.user_reports,
  public.user_safety_screenings,
  public.profiles,
  public.photo_assets,
  public.profile_voice_intros,
  public.profile_voice_intro_consents,
  public.identity_l3_consents,
  public.identity_l3_submissions,
  public.identity_l3_upload_tokens,
  public.identity_l3_media_purge_jobs,
  public.gift_delivery_orders,
  public.gift_delivery_order_events,
  public.gift_address_draft_consent_events,
  public.gift_address_drafts,
  public.gift_address_vault_entries,
  public.ad_consent_preferences,
  public.ad_consent_history
TO :"replay_role";

GRANT INSERT ON TABLE
  public.privacy_recovery_replay_receipts,
  public.privacy_recovery_replay_effects,
  public.privacy_recovery_replay_purge_obligations,
  public.gift_delivery_order_events,
  public.gift_address_draft_consent_events,
  public.gift_address_vault_access_events,
  public.ad_consent_history,
  public.identity_l3_consent_events,
  public.profile_voice_intro_consent_events,
  public.private_photo_purge_queue,
  public.private_voice_intro_purge_queue
TO :"replay_role";

GRANT UPDATE ON TABLE
  public.gift_delivery_orders,
  public.ad_consent_preferences,
  public.identity_l3_consents,
  public.identity_l3_upload_tokens,
  public.identity_l3_submissions,
  public.identity_l3_media_purge_jobs,
  public.profiles,
  public.profile_voice_intro_consents
TO :"replay_role";

GRANT DELETE ON TABLE
  public.gift_address_drafts,
  public.gift_address_vault_entries,
  public.photo_assets,
  public.profile_voice_intros
TO :"replay_role";

-- nextval() is required for the append-only audit and purge-queue rows.
-- USAGE is sufficient; the replay role deliberately receives no sequence
-- UPDATE privilege (setval()).
SELECT format('GRANT USAGE ON SEQUENCE %s TO %I', sequence_name, :'replay_role')
  FROM (
    SELECT pg_get_serial_sequence(format('public.%I', table_name), 'id') AS sequence_name
      FROM (VALUES
        ('gift_delivery_order_events'),
        ('gift_address_draft_consent_events'),
        ('gift_address_vault_access_events'),
        ('ad_consent_history'),
        ('identity_l3_consent_events'),
        ('profile_voice_intro_consent_events'),
        ('private_photo_purge_queue'),
        ('private_voice_intro_purge_queue')
      ) AS sequence_tables(table_name)
  ) AS sequences
 WHERE sequence_name IS NOT NULL
\gexec

\echo 'Granted allowlisted privacy-recovery replay privileges.'
 THEN 'true' ELSE 'false' END AS owner_role_valid
\gset
\if :owner_role_valid
\else
  \echo 'Owner role must use the dedicated vow_restore_owner_ prefix'
  \quit 2
\endif

SET ROLE :"owner_role";
\if :{?replay_role}
\else
  \echo 'Set replay_role to a pre-created vow_restore_replay_* LOGIN role'
  \quit 2
\endif

SELECT :'replay_role' ~ '^vow_restore_replay_[a-z0-9_]{1,36}$' AS replay_role_valid
\gset
\if :replay_role_valid
\else
  \echo 'Replay role must use the dedicated vow_restore_replay_ prefix'
  \quit 2
\endif

-- Run after restoring and migrating the disposable staging database, connected
-- as its NOLOGIN owner role (SET ROLE vow_restore_owner_*). The replay login
-- must be pre-created by the database administrator, have no role memberships,
-- and have no privileges other than these grants and ordinary SELECT access.
-- Normalize any prior direct grants before applying the reviewed allowlist.
-- Memberships and PUBLIC-derived grants are not hidden by these revocations;
-- the runtime guard independently rejects both.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM :"replay_role";
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM :"replay_role";
REVOKE ALL PRIVILEGES ON SCHEMA public FROM :"replay_role";
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'replay_role')
UNION ALL
SELECT format('REVOKE CREATE, TEMPORARY ON DATABASE %I FROM %I', current_database(), :'replay_role')
\gexec

GRANT USAGE ON SCHEMA public TO :"replay_role";

-- PostgreSQL grants EXECUTE on new functions to PUBLIC by default. Remove
-- that inherited capability from every SECURITY DEFINER function in the
-- disposable staging database; otherwise the replay target guard must reject
-- the role even when no explicit grant was made to it.
SELECT format(
  CASE WHEN p.prokind = 'p'
       THEN 'REVOKE EXECUTE ON PROCEDURE %I.%I(%s) FROM PUBLIC, %I'
       ELSE 'REVOKE EXECUTE ON FUNCTION %I.%I(%s) FROM PUBLIC, %I'
  END,
  n.nspname,
  p.proname,
  pg_get_function_identity_arguments(p.oid),
  :'replay_role'
)
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname <> 'information_schema'
   AND n.nspname NOT LIKE 'pg_%'
   AND p.prosecdef
   AND p.prokind IN ('f', 'p')
   AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
\gexec

GRANT SELECT ON TABLE
  public.privacy_recovery_events,
  public.privacy_recovery_ledger_intents,
  public.privacy_recovery_ledger_outbox,
  public.privacy_recovery_operations,
  public.privacy_recovery_replay_receipts,
  public.privacy_recovery_replay_effects,
  public.privacy_recovery_replay_purge_obligations,
  public.privacy_recovery_replay_purge_completions,
  public.private_photo_purge_queue,
  public.private_voice_intro_purge_queue,
  public.users,
  public.matches,
  public.user_blocks,
  public.user_reports,
  public.user_safety_screenings,
  public.profiles,
  public.photo_assets,
  public.profile_voice_intros,
  public.profile_voice_intro_consents,
  public.identity_l3_consents,
  public.identity_l3_submissions,
  public.identity_l3_upload_tokens,
  public.identity_l3_media_purge_jobs,
  public.gift_delivery_orders,
  public.gift_delivery_order_events,
  public.gift_address_draft_consent_events,
  public.gift_address_drafts,
  public.gift_address_vault_entries,
  public.ad_consent_preferences,
  public.ad_consent_history
TO :"replay_role";

GRANT INSERT ON TABLE
  public.privacy_recovery_replay_receipts,
  public.privacy_recovery_replay_effects,
  public.privacy_recovery_replay_purge_obligations,
  public.gift_delivery_order_events,
  public.gift_address_draft_consent_events,
  public.gift_address_vault_access_events,
  public.ad_consent_history,
  public.identity_l3_consent_events,
  public.profile_voice_intro_consent_events,
  public.private_photo_purge_queue,
  public.private_voice_intro_purge_queue
TO :"replay_role";

GRANT UPDATE ON TABLE
  public.gift_delivery_orders,
  public.ad_consent_preferences,
  public.identity_l3_consents,
  public.identity_l3_upload_tokens,
  public.identity_l3_submissions,
  public.identity_l3_media_purge_jobs,
  public.profiles,
  public.profile_voice_intro_consents
TO :"replay_role";

GRANT DELETE ON TABLE
  public.gift_address_drafts,
  public.gift_address_vault_entries,
  public.photo_assets,
  public.profile_voice_intros
TO :"replay_role";

-- nextval() is required for the append-only audit and purge-queue rows.
-- USAGE is sufficient; the replay role deliberately receives no sequence
-- UPDATE privilege (setval()).
SELECT format('GRANT USAGE ON SEQUENCE %s TO %I', sequence_name, :'replay_role')
  FROM (
    SELECT pg_get_serial_sequence(format('public.%I', table_name), 'id') AS sequence_name
      FROM (VALUES
        ('gift_delivery_order_events'),
        ('gift_address_draft_consent_events'),
        ('gift_address_vault_access_events'),
        ('ad_consent_history'),
        ('identity_l3_consent_events'),
        ('profile_voice_intro_consent_events'),
        ('private_photo_purge_queue'),
        ('private_voice_intro_purge_queue')
      ) AS sequence_tables(table_name)
  ) AS sequences
 WHERE sequence_name IS NOT NULL
\gexec

\echo 'Granted allowlisted privacy-recovery replay privileges.'
 THEN 'true' ELSE 'false' END AS replay_role_valid
\gset
\if :replay_role_valid
\else
  \echo 'Replay role must use the dedicated vow_restore_replay_ prefix'
  \quit 2
\endif

-- Run after restoring and migrating the disposable staging database, connected
-- as its NOLOGIN owner role (SET ROLE vow_restore_owner_*). The replay login
-- must be pre-created by the database administrator, have no role memberships,
-- and have no privileges other than these grants and ordinary SELECT access.
-- Normalize any prior direct grants before applying the reviewed allowlist.
-- Memberships and PUBLIC-derived grants are not hidden by these revocations;
-- the runtime guard independently rejects both.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM :"replay_role";
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM :"replay_role";
REVOKE ALL PRIVILEGES ON SCHEMA public FROM :"replay_role";
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'replay_role')
UNION ALL
SELECT format('REVOKE CREATE, TEMPORARY ON DATABASE %I FROM %I', current_database(), :'replay_role')
\gexec

GRANT USAGE ON SCHEMA public TO :"replay_role";

-- PostgreSQL grants EXECUTE on new functions to PUBLIC by default. Remove
-- that inherited capability from every SECURITY DEFINER function in the
-- disposable staging database; otherwise the replay target guard must reject
-- the role even when no explicit grant was made to it.
SELECT format(
  CASE WHEN p.prokind = 'p'
       THEN 'REVOKE EXECUTE ON PROCEDURE %I.%I(%s) FROM PUBLIC, %I'
       ELSE 'REVOKE EXECUTE ON FUNCTION %I.%I(%s) FROM PUBLIC, %I'
  END,
  n.nspname,
  p.proname,
  pg_get_function_identity_arguments(p.oid),
  :'replay_role'
)
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname <> 'information_schema'
   AND n.nspname NOT LIKE 'pg_%'
   AND p.prosecdef
   AND p.prokind IN ('f', 'p')
   AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
\gexec

GRANT SELECT ON TABLE
  public.privacy_recovery_events,
  public.privacy_recovery_ledger_intents,
  public.privacy_recovery_ledger_outbox,
  public.privacy_recovery_operations,
  public.privacy_recovery_replay_receipts,
  public.privacy_recovery_replay_effects,
  public.privacy_recovery_replay_purge_obligations,
  public.privacy_recovery_replay_purge_completions,
  public.private_photo_purge_queue,
  public.private_voice_intro_purge_queue,
  public.users,
  public.matches,
  public.user_blocks,
  public.user_reports,
  public.user_safety_screenings,
  public.profiles,
  public.photo_assets,
  public.profile_voice_intros,
  public.profile_voice_intro_consents,
  public.identity_l3_consents,
  public.identity_l3_submissions,
  public.identity_l3_upload_tokens,
  public.identity_l3_media_purge_jobs,
  public.gift_delivery_orders,
  public.gift_delivery_order_events,
  public.gift_address_draft_consent_events,
  public.gift_address_drafts,
  public.gift_address_vault_entries,
  public.ad_consent_preferences,
  public.ad_consent_history
TO :"replay_role";

GRANT INSERT ON TABLE
  public.privacy_recovery_replay_receipts,
  public.privacy_recovery_replay_effects,
  public.privacy_recovery_replay_purge_obligations,
  public.gift_delivery_order_events,
  public.gift_address_draft_consent_events,
  public.gift_address_vault_access_events,
  public.ad_consent_history,
  public.identity_l3_consent_events,
  public.profile_voice_intro_consent_events,
  public.private_photo_purge_queue,
  public.private_voice_intro_purge_queue
TO :"replay_role";

GRANT UPDATE ON TABLE
  public.gift_delivery_orders,
  public.ad_consent_preferences,
  public.identity_l3_consents,
  public.identity_l3_upload_tokens,
  public.identity_l3_submissions,
  public.identity_l3_media_purge_jobs,
  public.profiles,
  public.profile_voice_intro_consents
TO :"replay_role";

GRANT DELETE ON TABLE
  public.gift_address_drafts,
  public.gift_address_vault_entries,
  public.photo_assets,
  public.profile_voice_intros
TO :"replay_role";

-- nextval() is required for the append-only audit and purge-queue rows.
-- USAGE is sufficient; the replay role deliberately receives no sequence
-- UPDATE privilege (setval()).
SELECT format('GRANT USAGE ON SEQUENCE %s TO %I', sequence_name, :'replay_role')
  FROM (
    SELECT pg_get_serial_sequence(format('public.%I', table_name), 'id') AS sequence_name
      FROM (VALUES
        ('gift_delivery_order_events'),
        ('gift_address_draft_consent_events'),
        ('gift_address_vault_access_events'),
        ('ad_consent_history'),
        ('identity_l3_consent_events'),
        ('profile_voice_intro_consent_events'),
        ('private_photo_purge_queue'),
        ('private_voice_intro_purge_queue')
      ) AS sequence_tables(table_name)
  ) AS sequences
 WHERE sequence_name IS NOT NULL
\gexec

\echo 'Granted allowlisted privacy-recovery replay privileges.'
 THEN 'true' ELSE 'false' END AS owner_role_valid
\gset
\if :owner_role_valid
\else
  \echo 'Owner role must use the dedicated vow_restore_owner_ prefix'
  \quit 2
\endif

SET ROLE :"owner_role";
\if :{?replay_role}
\else
  \echo 'Set replay_role to a pre-created vow_restore_replay_* LOGIN role'
  \quit 2
\endif

SELECT :'replay_role' ~ '^vow_restore_replay_[a-z0-9_]{1,36}$' AS replay_role_valid
\gset
\if :replay_role_valid
\else
  \echo 'Replay role must use the dedicated vow_restore_replay_ prefix'
  \quit 2
\endif

-- Run after restoring and migrating the disposable staging database, connected
-- as its NOLOGIN owner role (SET ROLE vow_restore_owner_*). The replay login
-- must be pre-created by the database administrator, have no role memberships,
-- and have no privileges other than these grants and ordinary SELECT access.
-- Normalize any prior direct grants before applying the reviewed allowlist.
-- Memberships and PUBLIC-derived grants are not hidden by these revocations;
-- the runtime guard independently rejects both.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM :"replay_role";
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM :"replay_role";
REVOKE ALL PRIVILEGES ON SCHEMA public FROM :"replay_role";
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'replay_role')
UNION ALL
SELECT format('REVOKE CREATE, TEMPORARY ON DATABASE %I FROM %I', current_database(), :'replay_role')
\gexec

GRANT USAGE ON SCHEMA public TO :"replay_role";

-- PostgreSQL grants EXECUTE on new functions to PUBLIC by default. Remove
-- that inherited capability from every SECURITY DEFINER function in the
-- disposable staging database; otherwise the replay target guard must reject
-- the role even when no explicit grant was made to it.
SELECT format(
  CASE WHEN p.prokind = 'p'
       THEN 'REVOKE EXECUTE ON PROCEDURE %I.%I(%s) FROM PUBLIC, %I'
       ELSE 'REVOKE EXECUTE ON FUNCTION %I.%I(%s) FROM PUBLIC, %I'
  END,
  n.nspname,
  p.proname,
  pg_get_function_identity_arguments(p.oid),
  :'replay_role'
)
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname <> 'information_schema'
   AND n.nspname NOT LIKE 'pg_%'
   AND p.prosecdef
   AND p.prokind IN ('f', 'p')
   AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
\gexec

GRANT SELECT ON TABLE
  public.privacy_recovery_events,
  public.privacy_recovery_ledger_intents,
  public.privacy_recovery_ledger_outbox,
  public.privacy_recovery_operations,
  public.privacy_recovery_replay_receipts,
  public.privacy_recovery_replay_effects,
  public.privacy_recovery_replay_purge_obligations,
  public.privacy_recovery_replay_purge_completions,
  public.private_photo_purge_queue,
  public.private_voice_intro_purge_queue,
  public.users,
  public.matches,
  public.user_blocks,
  public.user_reports,
  public.user_safety_screenings,
  public.profiles,
  public.photo_assets,
  public.profile_voice_intros,
  public.profile_voice_intro_consents,
  public.identity_l3_consents,
  public.identity_l3_submissions,
  public.identity_l3_upload_tokens,
  public.identity_l3_media_purge_jobs,
  public.gift_delivery_orders,
  public.gift_delivery_order_events,
  public.gift_address_draft_consent_events,
  public.gift_address_drafts,
  public.gift_address_vault_entries,
  public.ad_consent_preferences,
  public.ad_consent_history
TO :"replay_role";

GRANT INSERT ON TABLE
  public.privacy_recovery_replay_receipts,
  public.privacy_recovery_replay_effects,
  public.privacy_recovery_replay_purge_obligations,
  public.gift_delivery_order_events,
  public.gift_address_draft_consent_events,
  public.gift_address_vault_access_events,
  public.ad_consent_history,
  public.identity_l3_consent_events,
  public.profile_voice_intro_consent_events,
  public.private_photo_purge_queue,
  public.private_voice_intro_purge_queue
TO :"replay_role";

GRANT UPDATE ON TABLE
  public.gift_delivery_orders,
  public.ad_consent_preferences,
  public.identity_l3_consents,
  public.identity_l3_upload_tokens,
  public.identity_l3_submissions,
  public.identity_l3_media_purge_jobs,
  public.profiles,
  public.profile_voice_intro_consents
TO :"replay_role";

GRANT DELETE ON TABLE
  public.gift_address_drafts,
  public.gift_address_vault_entries,
  public.photo_assets,
  public.profile_voice_intros
TO :"replay_role";

-- nextval() is required for the append-only audit and purge-queue rows.
-- USAGE is sufficient; the replay role deliberately receives no sequence
-- UPDATE privilege (setval()).
SELECT format('GRANT USAGE ON SEQUENCE %s TO %I', sequence_name, :'replay_role')
  FROM (
    SELECT pg_get_serial_sequence(format('public.%I', table_name), 'id') AS sequence_name
      FROM (VALUES
        ('gift_delivery_order_events'),
        ('gift_address_draft_consent_events'),
        ('gift_address_vault_access_events'),
        ('ad_consent_history'),
        ('identity_l3_consent_events'),
        ('profile_voice_intro_consent_events'),
        ('private_photo_purge_queue'),
        ('private_voice_intro_purge_queue')
      ) AS sequence_tables(table_name)
  ) AS sequences
 WHERE sequence_name IS NOT NULL
\gexec

\echo 'Granted allowlisted privacy-recovery replay privileges.'
