-- Enforce the hexadecimal HMAC contract at the D1 storage boundary too.
-- The Worker already validates these values, but database constraints must
-- remain authoritative if another writer or a future code path is introduced.
-- Rebuild rather than weakening append-only history; malformed historical
-- references abort the copy and leave the old protected table intact.

DROP TABLE IF EXISTS privacy_events_v4;

CREATE TABLE privacy_events_v4 (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  schema_version INTEGER NOT NULL CHECK (schema_version = 1),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'account_erasure_requested',
    'voice_intro_consent_withdrawn',
    'voice_intro_erasure_requested',
    'private_photo_erasure_requested',
    'identity_l3_consent_withdrawn',
    'ad_consent_revoked',
    'gift_order_consent_withdrawn',
    'gift_address_draft_consent_withdrawn'
  )),
  subject_ref TEXT NOT NULL CHECK (
    length(subject_ref) = 64 AND subject_ref NOT GLOB '*[^0-9a-fA-F]*'
  ),
  resource_ref TEXT CHECK (
    resource_ref IS NULL OR
    (length(resource_ref) = 64 AND resource_ref NOT GLOB '*[^0-9a-fA-F]*')
  ),
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL CHECK (
    length(payload_sha256) = 64 AND payload_sha256 NOT GLOB '*[^0-9a-fA-F]*'
  ),
  CHECK (
    event_type NOT IN ('gift_order_consent_withdrawn', 'gift_address_draft_consent_withdrawn')
    OR resource_ref IS NOT NULL
  )
);

CREATE TRIGGER privacy_events_v4_no_update
BEFORE UPDATE ON privacy_events_v4
BEGIN
  SELECT RAISE(ABORT, 'privacy ledger events are append-only');
END;

CREATE TRIGGER privacy_events_v4_no_delete
BEFORE DELETE ON privacy_events_v4
BEGIN
  SELECT RAISE(ABORT, 'privacy ledger events are append-only');
END;

INSERT INTO privacy_events_v4
  (sequence, event_id, schema_version, event_type, subject_ref, resource_ref,
   occurred_at, received_at, payload_sha256)
SELECT sequence, event_id, schema_version, event_type, subject_ref, resource_ref,
       occurred_at, received_at, payload_sha256
FROM privacy_events
ORDER BY sequence;

DROP TABLE privacy_events;
ALTER TABLE privacy_events_v4 RENAME TO privacy_events;

CREATE INDEX privacy_events_subject_sequence_idx
  ON privacy_events(subject_ref, sequence);

-- The replacement table retains its append-only triggers after the rename.
