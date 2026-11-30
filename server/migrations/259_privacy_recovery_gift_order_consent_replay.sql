-- Register gift-order consent withdrawal in the immutable replay evidence schema.
-- Migration 187 already admits this event in the imported Ledger staging table,
-- but migration 252 narrowed receipt/effect constraints to the media executor's
-- earlier event set. The gift-order executor now applies the full domain transition
-- and records a zero-purge receipt/effect just like the other consent-only events.
ALTER TABLE privacy_recovery_replay_receipts
  DROP CONSTRAINT IF EXISTS privacy_recovery_replay_receipts_event_type_check;
ALTER TABLE privacy_recovery_replay_receipts
  ADD CONSTRAINT privacy_recovery_replay_receipts_event_type_check
  CHECK (event_type IN (
    'private_photo_erasure_requested',
    'voice_intro_erasure_requested',
    'voice_intro_consent_withdrawn',
    'identity_l3_consent_withdrawn',
    'gift_address_draft_consent_withdrawn',
    'gift_order_consent_withdrawn',
    'ad_consent_revoked'
  ));

ALTER TABLE privacy_recovery_replay_receipts
  DROP CONSTRAINT IF EXISTS privacy_recovery_replay_receipts_event_outcome_check;
ALTER TABLE privacy_recovery_replay_receipts
  ADD CONSTRAINT privacy_recovery_replay_receipts_event_outcome_check
  CHECK (
    (event_type = 'private_photo_erasure_requested' AND outcome_code = 'photo_erasure_queued') OR
    (event_type = 'voice_intro_erasure_requested' AND outcome_code = 'voice_intro_erasure_queued') OR
    (event_type = 'voice_intro_consent_withdrawn' AND outcome_code = 'voice_intro_consent_withdrawn') OR
    (event_type = 'identity_l3_consent_withdrawn' AND outcome_code = 'identity_l3_consent_withdrawn') OR
    (event_type = 'gift_address_draft_consent_withdrawn' AND outcome_code = 'gift_address_draft_consent_withdrawn') OR
    (event_type = 'gift_order_consent_withdrawn' AND outcome_code = 'gift_order_consent_withdrawn') OR
    (event_type = 'ad_consent_revoked' AND outcome_code = 'ad_consent_revoked')
  );

ALTER TABLE privacy_recovery_replay_effects
  DROP CONSTRAINT IF EXISTS privacy_recovery_replay_effects_event_type_check;
ALTER TABLE privacy_recovery_replay_effects
  ADD CONSTRAINT privacy_recovery_replay_effects_event_type_check
  CHECK (event_type IN (
    'private_photo_erasure_requested',
    'voice_intro_erasure_requested',
    'voice_intro_consent_withdrawn',
    'identity_l3_consent_withdrawn',
    'gift_address_draft_consent_withdrawn',
    'gift_order_consent_withdrawn',
    'ad_consent_revoked'
  ));

ALTER TABLE privacy_recovery_replay_effects
  DROP CONSTRAINT IF EXISTS privacy_recovery_replay_effects_resource_check;
ALTER TABLE privacy_recovery_replay_effects
  ADD CONSTRAINT privacy_recovery_replay_effects_resource_check
  CHECK (
    (event_type IN (
      'private_photo_erasure_requested',
      'voice_intro_erasure_requested',
      'gift_address_draft_consent_withdrawn',
      'gift_order_consent_withdrawn'
    ) AND resource_id IS NOT NULL)
    OR
    (event_type IN ('voice_intro_consent_withdrawn', 'identity_l3_consent_withdrawn', 'ad_consent_revoked')
      AND resource_id IS NULL)
  );

COMMENT ON TABLE privacy_recovery_replay_receipts IS
  'Append-only receipts for successfully applied private-media erasures, ad-consent revocations, and recipient gift-order withdrawals. Receipts share a transaction with domain changes.';
COMMENT ON TABLE privacy_recovery_replay_effects IS
  'Immutable internal mapping of successfully replayed privacy events to restored subject/resource rows; gift-order and gift-draft withdrawals have a resource, while ad-consent revocation is subject-only. These consent events create no private-media purge obligation.';
