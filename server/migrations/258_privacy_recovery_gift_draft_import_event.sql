-- The external Ledger/outbox already supports this event, but the immutable
-- import table must accept it as well for restore replay and provenance checks.
ALTER TABLE privacy_recovery_events
  DROP CONSTRAINT IF EXISTS privacy_recovery_events_event_type_check;
ALTER TABLE privacy_recovery_events
  ADD CONSTRAINT privacy_recovery_events_event_type_check
  CHECK (event_type IN (
    'account_erasure_requested',
    'voice_intro_consent_withdrawn',
    'voice_intro_erasure_requested',
    'private_photo_erasure_requested',
    'identity_l3_consent_withdrawn',
    'ad_consent_revoked',
    'gift_order_consent_withdrawn',
    'gift_address_draft_consent_withdrawn'
  ));

ALTER TABLE privacy_recovery_events
  DROP CONSTRAINT IF EXISTS privacy_recovery_events_gift_resource_check;
ALTER TABLE privacy_recovery_events
  ADD CONSTRAINT privacy_recovery_events_gift_resource_check
  CHECK (
    event_type <> 'gift_address_draft_consent_withdrawn'
    OR resource_ref IS NOT NULL
  );

COMMENT ON CONSTRAINT privacy_recovery_events_gift_resource_check
  ON privacy_recovery_events IS
  'Gift-address-draft withdrawal events must identify the exact order resource for safe replay.';
