-- A gift-order consent withdrawal is scoped to one recipient and one durable
-- order. The JS Ledger payload builder and replay mapper require this resource,
-- so enforce the same invariant in every PostgreSQL persistence boundary.
-- Existing malformed rows abort this migration; they must be reconciled rather
-- than guessed or silently rewritten.

ALTER TABLE privacy_recovery_events
  ADD CONSTRAINT privacy_recovery_events_gift_order_resource_check
  CHECK (
    event_type <> 'gift_order_consent_withdrawn'
    OR COALESCE(resource_ref, '') ~ '^[a-fA-F0-9]{64}$'
  );

ALTER TABLE privacy_recovery_operations
  ADD CONSTRAINT privacy_recovery_operations_gift_order_resource_check
  CHECK (
    COALESCE(event_payload->>'event_type', '') <> 'gift_order_consent_withdrawn'
    OR (
      event_payload ? 'resource_ref'
      AND jsonb_typeof(event_payload->'resource_ref') = 'string'
      AND event_payload->>'resource_ref' ~ '^[a-f0-9]{64}$'
    )
  );

ALTER TABLE privacy_recovery_ledger_outbox
  ADD CONSTRAINT privacy_recovery_outbox_gift_order_resource_check
  CHECK (
    COALESCE(event_payload->>'event_type', '') <> 'gift_order_consent_withdrawn'
    OR (
      event_payload ? 'resource_ref'
      AND jsonb_typeof(event_payload->'resource_ref') = 'string'
      AND event_payload->>'resource_ref' ~ '^[a-f0-9]{64}$'
    )
  );

COMMENT ON CONSTRAINT privacy_recovery_events_gift_order_resource_check
  ON privacy_recovery_events IS
  'A staged gift-order consent withdrawal must identify exactly one order through its HMAC-pseudonymized resource reference.';
COMMENT ON CONSTRAINT privacy_recovery_operations_gift_order_resource_check
  ON privacy_recovery_operations IS
  'An ACK-gated gift-order consent withdrawal must carry its HMAC-pseudonymized order resource before Ledger acknowledgement.';
COMMENT ON CONSTRAINT privacy_recovery_outbox_gift_order_resource_check
  ON privacy_recovery_ledger_outbox IS
  'A delivered gift-order consent withdrawal must carry its HMAC-pseudonymized order resource.';
