-- Recheck sequence UPDATE privileges for the actual runtime LOGIN without
-- calling a scalar sequence-privilege function over a catalog scan. PostgreSQL may evaluate
-- scalar privilege functions before a relkind filter, passing non-sequence OIDs.
-- Include PUBLIC, the login and its only permitted inherited group, and future
-- sequence default ACLs so a later migration cannot silently widen the boundary.
DO $runtime_sequence_boundary$
DECLARE
  runtime_oid oid;
  login_oid oid;
BEGIN
  SELECT oid INTO runtime_oid FROM pg_roles WHERE rolname = 'vow_app_runtime';
  SELECT oid INTO login_oid FROM pg_roles WHERE rolname = 'vow_app_runtime_login';

  IF runtime_oid IS NULL THEN
    RAISE EXCEPTION 'vow_app_runtime group is missing';
  END IF;

  IF login_oid IS NULL THEN
    RAISE NOTICE 'vow_app_runtime_login is not provisioned yet; sequence boundary check deferred';
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_class c
      CROSS JOIN LATERAL aclexplode(
        COALESCE(c.relacl, acldefault('S', c.relowner))
      ) acl
     WHERE c.relkind = 'S'
       AND acl.grantee IN (login_oid, runtime_oid, 0::oid)
       AND acl.privilege_type = 'UPDATE'
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime_login has effective sequence UPDATE privilege';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_default_acl d
      CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
     WHERE d.defaclobjtype = 'S'
       AND acl.grantee IN (login_oid, runtime_oid, 0::oid)
       AND acl.privilege_type = 'UPDATE'
  ) THEN
    RAISE EXCEPTION 'vow_app_runtime_login has future sequence UPDATE default privilege';
  END IF;
END;
$runtime_sequence_boundary$;
