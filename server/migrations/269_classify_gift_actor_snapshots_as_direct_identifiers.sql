-- Be explicit that the retained actor snapshots are direct UUIDs, not
-- pseudonyms. This is documentation of the current schema boundary, not an
-- anonymization migration. Replacing them requires a separately reviewed,
-- keyed and versioned migration plus retention/replay compatibility.
COMMENT ON COLUMN gift_address_draft_consent_events.actor_ref IS
  'Direct UUID snapshot of the original actor. This remains linkable personal data; it is not pseudonymized. Retained when the live actor FK is nulled.';
COMMENT ON COLUMN gift_address_vault_access_events.actor_ref IS
  'Direct UUID snapshot of the original actor. This remains linkable personal data; it is not pseudonymized. Retained when the live actor FK is nulled.';
COMMENT ON COLUMN gift_delivery_order_events.actor_ref IS
  'Direct UUID snapshot of the original actor. This remains linkable personal data; it is not pseudonymized. Retained when the live actor FK is nulled.';
