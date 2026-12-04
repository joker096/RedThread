-- Persist non-PII provider receipts independently from the account row.
CREATE TABLE identity_verification_erasure_session_receipts (
  vendor_data UUID NOT NULL,
  session_id UUID NOT NULL,
  instruction_id TEXT NOT NULL CHECK (length(instruction_id) BETWEEN 1 AND 255),
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'provider_accepted', 'absence_verified')),
  provider_response_received BOOLEAN NOT NULL DEFAULT FALSE,
  face_retention_outcome TEXT
    CHECK (face_retention_outcome IS NULL OR face_retention_outcome IN ('deleted', 'none')),
  biometric_template_uuid_is_null BOOLEAN,
  biometric_template_expires_at_is_null BOOLEAN,
  already_absent BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_child_verifications INTEGER
    CHECK (deleted_child_verifications IS NULL OR deleted_child_verifications >= 0),
  absence_verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (vendor_data, session_id),
  CHECK (
    (status = 'requested' AND provider_response_received = FALSE AND
      face_retention_outcome IS NULL AND biometric_template_uuid_is_null IS NULL AND
      biometric_template_expires_at_is_null IS NULL AND deleted_child_verifications IS NULL AND
      absence_verified_at IS NULL AND already_absent = FALSE)
    OR
    (status = 'provider_accepted' AND provider_response_received = TRUE AND
      (already_absent = TRUE OR (face_retention_outcome IN ('deleted', 'none') AND
        biometric_template_uuid_is_null IS TRUE AND biometric_template_expires_at_is_null IS TRUE)) AND
      absence_verified_at IS NULL)
    OR
    (status = 'absence_verified' AND absence_verified_at IS NOT NULL AND
      ((provider_response_received = FALSE AND face_retention_outcome IS NULL AND
        biometric_template_uuid_is_null IS NULL AND biometric_template_expires_at_is_null IS NULL
        AND already_absent = FALSE AND deleted_child_verifications IS NULL)
       OR (provider_response_received = TRUE AND
        (already_absent = TRUE OR
          (face_retention_outcome IN ('deleted', 'none') AND
           biometric_template_uuid_is_null IS TRUE AND biometric_template_expires_at_is_null IS TRUE)))))
  )
);

CREATE TABLE identity_verification_erasure_user_receipts (
  vendor_data UUID NOT NULL,
  attempt INTEGER NOT NULL CHECK (attempt >= 1),
  instruction_id TEXT NOT NULL CHECK (length(instruction_id) BETWEEN 1 AND 255),
  provider_deleted_count INTEGER NOT NULL CHECK (provider_deleted_count BETWEEN 0 AND 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (vendor_data, attempt)
);

CREATE OR REPLACE FUNCTION guard_identity_verification_erasure_receipts()
RETURNS trigger LANGUAGE plpgsql
AS $didit_erasure_receipt$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Didit erasure receipts are append-only'
      USING ERRCODE = '55000';
  END IF;
  IF NEW.vendor_data IS DISTINCT FROM OLD.vendor_data
     OR NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.instruction_id IS DISTINCT FROM OLD.instruction_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Didit session erasure receipt identity is immutable'
      USING ERRCODE = '55000';
  END IF;
  IF OLD.status = 'absence_verified' THEN
    RAISE EXCEPTION 'verified Didit session erasure receipts are immutable'
      USING ERRCODE = '55000';
  END IF;
  IF NEW.status NOT IN (OLD.status, 'provider_accepted', 'absence_verified') THEN
    RAISE EXCEPTION 'invalid Didit session erasure receipt transition'
      USING ERRCODE = '23514';
  END IF;
  IF OLD.provider_response_received AND NOT NEW.provider_response_received THEN
    RAISE EXCEPTION 'Didit provider receipt cannot be revoked'
      USING ERRCODE = '55000';
  END IF;
  IF OLD.provider_response_received AND (
       NEW.face_retention_outcome IS DISTINCT FROM OLD.face_retention_outcome
       OR NEW.biometric_template_uuid_is_null IS DISTINCT FROM OLD.biometric_template_uuid_is_null
       OR NEW.biometric_template_expires_at_is_null IS DISTINCT FROM OLD.biometric_template_expires_at_is_null
       OR NEW.already_absent IS DISTINCT FROM OLD.already_absent
       OR NEW.deleted_child_verifications IS DISTINCT FROM OLD.deleted_child_verifications
     ) THEN
    RAISE EXCEPTION 'Didit provider response receipt fields are immutable'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$didit_erasure_receipt$;

CREATE TRIGGER identity_verification_erasure_session_receipts_guard
  BEFORE UPDATE OR DELETE ON identity_verification_erasure_session_receipts
  FOR EACH ROW EXECUTE FUNCTION guard_identity_verification_erasure_receipts();

CREATE OR REPLACE FUNCTION prevent_identity_verification_erasure_receipts_truncate()
RETURNS trigger LANGUAGE plpgsql
AS $didit_receipt_truncate$
BEGIN
  RAISE EXCEPTION 'Didit erasure receipts cannot be truncated'
    USING ERRCODE = '55000';
END;
$didit_receipt_truncate$;

CREATE TRIGGER identity_verification_erasure_session_receipts_no_truncate
  BEFORE TRUNCATE ON identity_verification_erasure_session_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_identity_verification_erasure_receipts_truncate();
CREATE TRIGGER identity_verification_erasure_user_receipts_no_truncate
  BEFORE TRUNCATE ON identity_verification_erasure_user_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_identity_verification_erasure_receipts_truncate();

CREATE OR REPLACE FUNCTION prevent_identity_verification_erasure_user_receipt_mutation()
RETURNS trigger LANGUAGE plpgsql
AS $didit_user_receipt$
BEGIN
  RAISE EXCEPTION 'Didit User erasure receipts are append-only'
    USING ERRCODE = '55000';
END;
$didit_user_receipt$;

CREATE TRIGGER identity_verification_erasure_user_receipts_no_mutation
  BEFORE UPDATE OR DELETE ON identity_verification_erasure_user_receipts
  FOR EACH ROW EXECUTE FUNCTION prevent_identity_verification_erasure_user_receipt_mutation();

GRANT SELECT, INSERT, UPDATE ON identity_verification_erasure_session_receipts TO vow_app_runtime;
GRANT SELECT, INSERT ON identity_verification_erasure_user_receipts TO vow_app_runtime;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON identity_verification_erasure_session_receipts FROM vow_app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON identity_verification_erasure_user_receipts FROM vow_app_runtime;

COMMENT ON TABLE identity_verification_erasure_session_receipts IS
  'Append-only Didit session erasure receipts with a single forward-only transition to independently verified provider absence; no PII or media.';
COMMENT ON TABLE identity_verification_erasure_user_receipts IS
  'Append-only Didit User deletion receipts per worker attempt; retains only opaque vendor_data, instruction reference and provider deleted count.';
