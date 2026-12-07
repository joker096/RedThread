\set ON_ERROR_STOP on
\if :{?owner_role}
\else
  \echo 'Set owner_role to the dedicated vow_restore_owner_* NOLOGIN role'
  \quit 2
\endif
\if :{?snapshot_id}
\else
  \echo 'Set snapshot_id from the authenticated v5 manifest'
  \quit 2
\endif
\if :{?manifest_sha256}
\else
  \echo 'Set manifest_sha256 from manifest.txt'
  \quit 2
\endif
\if :{?ledger_archive_sha256}
\else
  \echo 'Set ledger_archive_sha256 from the authenticated manifest'
  \quit 2
\endif
\if :{?snapshot_sequence}
\else
  \echo 'Set snapshot_sequence from the authenticated v5 manifest'
  \quit 2
\endif
\if :{?through_sequence}
\else
  \echo 'Set through_sequence from the authenticated v5 manifest'
  \quit 2
\endif
\if :{?event_count}
\else
  \echo 'Set event_count from the authenticated v5 manifest'
  \quit 2
\endif

BEGIN;
SET ROLE :"owner_role";

CREATE TABLE IF NOT EXISTS public.privacy_recovery_restore_imports (
  snapshot_id TEXT PRIMARY KEY
    CHECK (snapshot_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  manifest_sha256 TEXT NOT NULL
    CHECK (manifest_sha256 ~ '^[a-fA-F0-9]{64}$'),
  ledger_archive_sha256 TEXT NOT NULL
    CHECK (ledger_archive_sha256 ~ '^[a-fA-F0-9]{64}$'),
  snapshot_ledger_sequence BIGINT NOT NULL
    CHECK (snapshot_ledger_sequence >= 0),
  through_sequence BIGINT NOT NULL
    CHECK (through_sequence >= snapshot_ledger_sequence),
  event_count INTEGER NOT NULL
    CHECK (event_count >= 0 AND event_count = through_sequence),
  restored_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp()
);

CREATE OR REPLACE FUNCTION prevent_privacy_recovery_restore_import_mutation()
RETURNS trigger LANGUAGE plpgsql AS $privacy_restore_import_immutable$
BEGIN
  RAISE EXCEPTION 'privacy recovery restore import attestations are immutable'
    USING ERRCODE = '55000';
END;
$privacy_restore_import_immutable$;

DROP TRIGGER IF EXISTS privacy_recovery_restore_imports_no_update
  ON public.privacy_recovery_restore_imports;
CREATE TRIGGER privacy_recovery_restore_imports_no_update
  BEFORE UPDATE ON public.privacy_recovery_restore_imports
  FOR EACH ROW EXECUTE FUNCTION prevent_privacy_recovery_restore_import_mutation();

DROP TRIGGER IF EXISTS privacy_recovery_restore_imports_no_delete
  ON public.privacy_recovery_restore_imports;
CREATE TRIGGER privacy_recovery_restore_imports_no_delete
  BEFORE DELETE ON public.privacy_recovery_restore_imports
  FOR EACH ROW EXECUTE FUNCTION prevent_privacy_recovery_restore_import_mutation();

DROP TRIGGER IF EXISTS privacy_recovery_restore_imports_no_truncate
  ON public.privacy_recovery_restore_imports;
CREATE TRIGGER privacy_recovery_restore_imports_no_truncate
  BEFORE TRUNCATE ON public.privacy_recovery_restore_imports
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_privacy_recovery_restore_import_mutation();

REVOKE ALL PRIVILEGES ON TABLE public.privacy_recovery_restore_imports FROM PUBLIC;
REVOKE ALL PRIVILEGES ON TABLE public.privacy_recovery_restore_imports FROM vow_app_runtime;


INSERT INTO public.privacy_recovery_restore_imports
  (snapshot_id, manifest_sha256, ledger_archive_sha256,
   snapshot_ledger_sequence, through_sequence, event_count)
VALUES
  (:'snapshot_id', lower(:'manifest_sha256'), lower(:'ledger_archive_sha256'),
   :snapshot_sequence, :through_sequence, :event_count)
ON CONFLICT (snapshot_id) DO NOTHING;

SELECT (
  manifest_sha256 = lower(:'manifest_sha256') AND
  ledger_archive_sha256 = lower(:'ledger_archive_sha256') AND
  snapshot_ledger_sequence = :snapshot_sequence AND
  through_sequence = :through_sequence AND
  event_count = :event_count
) AS restore_marker_matches
FROM public.privacy_recovery_restore_imports
WHERE snapshot_id = :'snapshot_id'
\gset

\if :restore_marker_matches
  \echo 'Authenticated v5 restore snapshot marker verified.'
\else
  \echo 'Existing restore snapshot marker conflicts with the authenticated bundle.'
  \quit 1
\endif

RESET ROLE;
COMMIT;
