const DATABASE_NAME = /^vow_restore_[a-z0-9_]{1,48}$/;
const DATABASE_ROLE = /^vow_restore_[a-z0-9_]{1,48}$/;
const CONFIRMATION = 'ISOLATED_RESTORE_ONLY';

export function assertPrivacyRecoveryRestoreTargetConfig(env = process.env) {
  if (env.NODE_ENV === 'production' || env.PRIVACY_RECOVERY_RESTORE_ISOLATED !== 'true' ||
      typeof env.PRIVACY_RECOVERY_RESTORE_DATABASE_NAME !== 'string' ||
      !DATABASE_NAME.test(env.PRIVACY_RECOVERY_RESTORE_DATABASE_NAME) ||
      typeof env.PRIVACY_RECOVERY_RESTORE_DATABASE_ROLE !== 'string' ||
      !DATABASE_ROLE.test(env.PRIVACY_RECOVERY_RESTORE_DATABASE_ROLE) ||
      env.PRIVACY_RECOVERY_RESTORE_CONFIRMATION !== CONFIRMATION) {
    throw new Error('privacy_recovery_restore_target_not_explicitly_configured');
  }
}

export async function assertPrivacyRecoveryRestoreTarget(client, env = process.env) {
  assertPrivacyRecoveryRestoreTargetConfig(env);
  const identity = await client.query(
    'SELECT current_database() AS database_name, current_user AS database_role'
  );
  const row = identity.rows?.[0];
  if (!row ||
      row.database_name !== env.PRIVACY_RECOVERY_RESTORE_DATABASE_NAME ||
      row.database_role !== env.PRIVACY_RECOVERY_RESTORE_DATABASE_ROLE) {
    throw new Error('privacy_recovery_restore_database_identity_mismatch');
  }

  const privileges = await client.query(
    `SELECT r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication,
            r.rolbypassrls, r.rolcanlogin,
            EXISTS (
              SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid
            ) AS has_role_memberships,
            EXISTS (
              SELECT 1 FROM pg_auth_members m WHERE m.roleid = r.oid
            ) AS has_role_grantees,
            EXISTS (
              SELECT 1
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname <> 'information_schema'
                 AND n.nspname NOT LIKE 'pg_%'
                 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
                 AND (
                   has_table_privilege(current_user, c.oid, 'INSERT') OR
                   has_table_privilege(current_user, c.oid, 'UPDATE') OR
                   has_table_privilege(current_user, c.oid, 'DELETE') OR
                   has_table_privilege(current_user, c.oid, 'TRUNCATE') OR
                   has_table_privilege(current_user, c.oid, 'REFERENCES') OR
                   has_table_privilege(current_user, c.oid, 'TRIGGER') OR
                   has_any_column_privilege(current_user, c.oid, 'INSERT,UPDATE,REFERENCES')
                 )
            ) AS has_relation_write_privileges,
            EXISTS (
              SELECT 1
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname <> 'information_schema'
                 AND n.nspname NOT LIKE 'pg_%'
                 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
                 AND has_any_column_privilege(current_user, c.oid, 'INSERT,UPDATE,REFERENCES')
            ) AS has_column_write_privileges,
            EXISTS (
              SELECT 1
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname <> 'information_schema'
                 AND n.nspname NOT LIKE 'pg_%'
                 AND c.relkind = 'S'
                 AND EXISTS (
                   SELECT 1
                     FROM aclexplode(COALESCE(c.relacl, acldefault('S', c.relowner))) AS sequence_acl
                    WHERE sequence_acl.grantee IN (r.oid, 0::oid)
                      AND sequence_acl.privilege_type IN ('USAGE', 'UPDATE')
                 )
            ) AS has_sequence_write_privileges,
            EXISTS (
              SELECT 1 FROM pg_namespace n
               WHERE n.nspname <> 'information_schema'
                 AND n.nspname NOT LIKE 'pg_%'
                 AND has_schema_privilege(current_user, n.oid, 'CREATE')
            ) AS has_schema_create_privileges,
            EXISTS (
              SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
               WHERE n.nspname <> 'information_schema'
                 AND n.nspname NOT LIKE 'pg_%'
                 AND p.prosecdef
                 AND p.prokind IN ('f', 'p')
                 AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
                 AND has_function_privilege(current_user, p.oid, 'EXECUTE')
            ) AS has_security_definer_execute_privileges,
            has_database_privilege(current_user, current_database(), 'CREATE')
              AS has_database_create_privilege,
            has_database_privilege(current_user, current_database(), 'TEMP')
              AS has_database_temp_privilege,
            (pg_my_temp_schema() <> 0) AS has_existing_temp_schema
       FROM pg_roles r
      WHERE r.rolname = current_user`
  );
  const role = privileges.rows?.[0];
  if (!role ||
      role.rolsuper || role.rolcreatedb || role.rolcreaterole || role.rolreplication ||
      role.rolbypassrls || !role.rolcanlogin || role.has_role_memberships || role.has_role_grantees ||
      role.has_relation_write_privileges || role.has_column_write_privileges || role.has_sequence_write_privileges ||
      role.has_schema_create_privileges || role.has_security_definer_execute_privileges ||
      role.has_database_create_privilege ||
      role.has_database_temp_privilege || role.has_existing_temp_schema) {
    throw new Error('privacy_recovery_restore_database_role_not_read_only');
  }
  return { databaseName: row.database_name, databaseRole: row.database_role, readOnlyRole: true };
}


const REPLAY_READ_TABLES = Object.freeze(["privacy_recovery_events","privacy_recovery_restore_imports","privacy_recovery_replay_receipts","users","profiles","photo_assets","profile_voice_intros","profile_voice_intro_consents","profile_voice_intro_consent_events","identity_l3_consents","identity_l3_consent_events","identity_l3_submissions","identity_l3_upload_tokens","identity_l3_media_purge_jobs","gift_delivery_orders","gift_address_draft_consent_events","gift_address_drafts","gift_address_vault_entries","ad_consent_preferences"]);
const REPLAY_WRITE_TABLES = Object.freeze(["privacy_recovery_events","privacy_recovery_restore_imports","privacy_recovery_replay_receipts","privacy_recovery_replay_effects","privacy_recovery_replay_purge_obligations","gift_delivery_orders","gift_delivery_order_events","gift_address_draft_consent_events","gift_address_drafts","gift_address_vault_entries","gift_address_vault_access_events","ad_consent_preferences","ad_consent_history","identity_l3_consents","identity_l3_consent_events","identity_l3_upload_tokens","identity_l3_submissions","identity_l3_media_purge_jobs","profiles","photo_assets","profile_voice_intros","profile_voice_intro_consents","profile_voice_intro_consent_events","private_photo_purge_queue","private_voice_intro_purge_queue"]);
const REPLAY_SEQUENCE_NAMES = Object.freeze(["gift_delivery_order_events_id_seq","gift_address_draft_consent_events_id_seq","gift_address_vault_access_events_id_seq","ad_consent_history_id_seq","identity_l3_consent_events_id_seq","profile_voice_intro_consent_events_id_seq","private_photo_purge_queue_id_seq","private_voice_intro_purge_queue_id_seq"]);

/**
 * Validate a dedicated replay login. Unlike the read-only inventory role, this
 * role may mutate only the small set of domain/evidence tables required by the
 * replay executor. It must never own restored objects or hold DDL, TRUNCATE,
 * REFERENCES, TRIGGER, sequence UPDATE, superuser, membership or definer powers.
 */
export async function assertPrivacyRecoveryReplayTarget(client, env = process.env) {
  assertPrivacyRecoveryRestoreTargetConfig(env);
  if (!/^vow_restore_replay_[a-z0-9_]{1,36}$/.test(env.PRIVACY_RECOVERY_RESTORE_DATABASE_ROLE || '')) {
    throw new Error('privacy_recovery_replay_role_name_invalid');
  }
  const identity = await client.query(
    'SELECT current_database() AS database_name, current_user AS database_role'
  );
  const row = identity.rows?.[0];
  if (!row ||
      row.database_name !== env.PRIVACY_RECOVERY_RESTORE_DATABASE_NAME ||
      row.database_role !== env.PRIVACY_RECOVERY_RESTORE_DATABASE_ROLE) {
    throw new Error('privacy_recovery_restore_database_identity_mismatch');
  }

  const privileges = await client.query(
    `SELECT r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication,
            r.rolbypassrls, r.rolcanlogin,
            EXISTS (
              SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid
            ) AS has_role_memberships,
            EXISTS (
              SELECT 1 FROM pg_auth_members m WHERE m.roleid = r.oid
            ) AS has_role_grantees,
            EXISTS (
              SELECT 1
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname <> 'information_schema'
                 AND n.nspname NOT LIKE 'pg_%'
                 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
                 AND (n.nspname <> 'public' OR c.relname <> ALL($1::text[]))
                 AND (
                   has_table_privilege(current_user, c.oid, 'SELECT') OR
                   has_any_column_privilege(current_user, c.oid, 'SELECT')
                 )
            ) AS has_relation_read_outside_allowlist,
            EXISTS (
              SELECT 1
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname <> 'information_schema'
                 AND n.nspname NOT LIKE 'pg_%'
                 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
                 AND (n.nspname <> 'public' OR c.relname <> ALL($2::text[]))
                 AND (
                   has_table_privilege(current_user, c.oid, 'INSERT') OR
                   has_table_privilege(current_user, c.oid, 'UPDATE') OR
                   has_table_privilege(current_user, c.oid, 'DELETE') OR
                   has_any_column_privilege(current_user, c.oid, 'INSERT,UPDATE,REFERENCES')
                 )
            ) AS has_relation_write_outside_allowlist,
            EXISTS (
              SELECT 1
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname <> 'information_schema'
                 AND n.nspname NOT LIKE 'pg_%'
                 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
                 AND (
                   has_table_privilege(current_user, c.oid, 'TRUNCATE') OR
                   has_table_privilege(current_user, c.oid, 'REFERENCES') OR
                   has_table_privilege(current_user, c.oid, 'TRIGGER') OR
                   has_any_column_privilege(current_user, c.oid, 'REFERENCES')
                 )
            ) AS has_unsafe_relation_privileges,
            EXISTS (
              SELECT 1
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname <> 'information_schema'
                 AND n.nspname NOT LIKE 'pg_%'
                 AND c.relkind = 'S'
                 AND (n.nspname <> 'public' OR c.relname <> ALL($3::text[]))
                 AND EXISTS (
                   SELECT 1
                     FROM aclexplode(COALESCE(c.relacl, acldefault('S', c.relowner))) AS sequence_acl
                    WHERE sequence_acl.grantee IN (r.oid, 0::oid)
                      AND sequence_acl.privilege_type IN ('USAGE', 'UPDATE')
                 )
            ) AS has_sequence_write_outside_allowlist,
            EXISTS (
              SELECT 1
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname <> 'information_schema'
                 AND n.nspname NOT LIKE 'pg_%'
                 AND c.relkind = 'S'
                 AND EXISTS (
                   SELECT 1
                     FROM aclexplode(COALESCE(c.relacl, acldefault('S', c.relowner))) AS sequence_acl
                    WHERE sequence_acl.grantee IN (r.oid, 0::oid)
                      AND sequence_acl.privilege_type = 'UPDATE'
                 )
            ) AS has_sequence_update_privileges,
            EXISTS (
              SELECT 1
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname <> 'information_schema'
                 AND n.nspname NOT LIKE 'pg_%'
                 AND c.relkind = 'S'
                 AND EXISTS (
                   SELECT 1
                     FROM aclexplode(COALESCE(c.relacl, acldefault('S', c.relowner))) AS sequence_acl
                    WHERE sequence_acl.grantee IN (r.oid, 0::oid)
                      AND sequence_acl.privilege_type = 'SELECT'
                 )
            ) AS has_sequence_select_privileges,
            (
              EXISTS (
                SELECT 1
                  FROM pg_class c
                  JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname <> 'information_schema'
                   AND n.nspname NOT LIKE 'pg_%'
                   AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
                   AND c.relowner = r.oid
              ) OR EXISTS (
                SELECT 1
                  FROM pg_proc p
                  JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname <> 'information_schema'
                   AND n.nspname NOT LIKE 'pg_%'
                   AND p.proowner = r.oid
              ) OR EXISTS (
                SELECT 1
                  FROM pg_type t
                  JOIN pg_namespace n ON n.oid = t.typnamespace
                 WHERE n.nspname <> 'information_schema'
                   AND n.nspname NOT LIKE 'pg_%'
                   AND t.typowner = r.oid
              ) OR EXISTS (
                SELECT 1
                  FROM pg_namespace n
                 WHERE n.nspname <> 'information_schema'
                   AND n.nspname NOT LIKE 'pg_%'
                   AND n.nspowner = r.oid
              ) OR EXISTS (
                SELECT 1 FROM pg_extension e WHERE e.extowner = r.oid
              )
            ) AS owns_database_objects,
            EXISTS (
              SELECT 1
                FROM pg_namespace n
               WHERE n.nspname <> 'information_schema'
                 AND n.nspname NOT LIKE 'pg_%'
                 AND has_schema_privilege(current_user, n.oid, 'CREATE')
            ) AS has_schema_create_privileges,
            EXISTS (
              SELECT 1
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
               WHERE n.nspname <> 'information_schema'
                 AND n.nspname NOT LIKE 'pg_%'
                 AND p.prosecdef
                 AND p.prokind IN ('f', 'p')
                 AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
                 AND has_function_privilege(current_user, p.oid, 'EXECUTE')
            ) AS has_security_definer_execute_privileges,
            has_database_privilege(current_user, current_database(), 'CREATE')
              AS has_database_create_privilege,
            has_database_privilege(current_user, current_database(), 'TEMP')
              AS has_database_temp_privilege,
            (pg_my_temp_schema() <> 0) AS has_existing_temp_schema
       FROM pg_roles r
      WHERE r.rolname = current_user`,
    [REPLAY_READ_TABLES, REPLAY_WRITE_TABLES, REPLAY_SEQUENCE_NAMES]
  );
  const role = privileges.rows?.[0];
  if (!role ||
      role.rolsuper || role.rolcreatedb || role.rolcreaterole || role.rolreplication ||
      role.rolbypassrls || !role.rolcanlogin || role.has_role_memberships || role.has_role_grantees ||
      role.has_relation_read_outside_allowlist || role.has_relation_write_outside_allowlist || role.has_unsafe_relation_privileges ||
      role.has_sequence_write_outside_allowlist || role.has_sequence_update_privileges || role.has_sequence_select_privileges ||
      role.owns_database_objects || role.has_schema_create_privileges ||
      role.has_security_definer_execute_privileges || role.has_database_create_privilege ||
      role.has_database_temp_privilege || role.has_existing_temp_schema) {
    throw new Error('privacy_recovery_replay_database_role_privileges_invalid');
  }
  return {
    databaseName: row.database_name,
    databaseRole: row.database_role,
    replayRole: true,
    writeScope: 'allowlisted'
  };
}
