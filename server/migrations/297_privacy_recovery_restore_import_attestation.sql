-- Bind the isolated staging import to the exact authenticated v5 bundle.
-- This is provenance metadata only; it does not authorize domain replay or activation.
CREATE TABLE IF NOT EXISTS privacy_recovery_restore_imports (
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
  imported_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp()
);

CREATE OR REPLACE FUNCTION prevent_privacy_recovery_restore_import_mutation()
RETURNS trigger LANGUAGE plpgsql AS $privacy_restore_import_immutable$
BEGIN
  RAISE EXCEPTION 'privacy recovery restore import attestations are immutable'
    USING ERRCODE = '55000';
END;
$privacy_restore_import_immutable$;

DROP TRIGGER IF EXISTS privacy_recovery_restore_imports_no_update
  ON privacy_recovery_restore_imports;
CREATE TRIGGER privacy_recovery_restore_imports_no_update
  BEFORE UPDATE ON privacy_recovery_restore_imports
  FOR EACH ROW EXECUTE FUNCTION prevent_privacy_recovery_restore_import_mutation();

DROP TRIGGER IF EXISTS privacy_recovery_restore_imports_no_delete
  ON privacy_recovery_restore_imports;
CREATE TRIGGER privacy_recovery_restore_imports_no_delete
  BEFORE DELETE ON privacy_recovery_restore_imports
  FOR EACH ROW EXECUTE FUNCTION prevent_privacy_recovery_restore_import_mutation();

REVOKE ALL PRIVILEGES ON TABLE privacy_recovery_restore_imports FROM PUBLIC;
-- Migration-owner default ACLs grant DML to the shared application runtime; this
-- restore-only provenance table is explicitly excluded from that broad grant.
REVOKE ALL PRIVILEGES ON TABLE privacy_recovery_restore_imports FROM vow_app_runtime;

COMMENT ON TABLE privacy_recovery_restore_imports IS
  'Immutable record binding an isolated privacy Ledger staging import to the authenticated v5 backup snapshot, manifest digest, encrypted Ledger archive digest and exact sequence range. It is provenance evidence only, not replay completion or restore activation.';
