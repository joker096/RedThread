-- Replace perpetual Premium with a fixed, non-renewing term capped at one year.
-- Historical lifetime purchases are converted using their immutable provider
-- transaction time (or the linked checkout timestamp when the provider event
-- predates transaction-history capture). No date is extended from migration time.
ALTER TABLE paddle_checkout_attempts
  DROP CONSTRAINT IF EXISTS paddle_checkout_attempts_plan_check;
ALTER TABLE paddle_checkout_attempts
  ADD CONSTRAINT paddle_checkout_attempts_plan_check
  CHECK (plan IN ('1month', '3months', '12months', 'lifetime'));

ALTER TABLE paddle_checkout_attempt_history
  DROP CONSTRAINT IF EXISTS paddle_checkout_attempt_history_plan_check;
ALTER TABLE paddle_checkout_attempt_history
  ADD CONSTRAINT paddle_checkout_attempt_history_plan_check
  CHECK (plan IN ('1month', '3months', '12months', 'lifetime'));

ALTER TABLE paddle_transaction_events
  DROP CONSTRAINT IF EXISTS paddle_transaction_events_plan_check;
ALTER TABLE paddle_transaction_events
  ADD CONSTRAINT paddle_transaction_events_plan_check
  CHECK (plan IS NULL OR plan IN ('1month', '3months', '12months', 'lifetime'));

ALTER TABLE paddle_lifetime_entitlements
  DROP CONSTRAINT IF EXISTS paddle_lifetime_entitlements_status_reason_check;
ALTER TABLE paddle_lifetime_entitlements
  ADD CONSTRAINT paddle_lifetime_entitlements_status_reason_check
  CHECK (
    (status = 'active' AND revoke_reason IS NULL)
    OR
    (status = 'revoked' AND revoke_reason IS NOT NULL
      AND revoke_reason IN ('paddle_full_refund', 'paddle_chargeback', 'max_duration_policy'))
  );

CREATE TABLE paddle_fixed_term_entitlements (
  transaction_id TEXT PRIMARY KEY CHECK (transaction_id ~ '^txn_[A-Za-z0-9]+$'),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  plan TEXT NOT NULL CHECK (plan IN ('12months', 'lifetime')),
  starts_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
  revoke_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  CHECK (
    starts_at <= created_at + INTERVAL '5 minutes'
    AND expires_at > starts_at
    AND expires_at <= starts_at + INTERVAL '1 year'
    AND expires_at <= created_at + INTERVAL '1 year'
  ),
  CHECK (
    (status = 'active' AND revoke_reason IS NULL)
    OR
    (status = 'revoked' AND revoke_reason IN ('paddle_full_refund', 'paddle_chargeback'))
  )
);

CREATE INDEX paddle_fixed_term_entitlements_user_expiry_idx
  ON paddle_fixed_term_entitlements(user_id, expires_at DESC)
  WHERE status = 'active';

-- Backfill only from a durable transaction/checkout timestamp. The entitlement
-- table's own created_at is deliberately not used: migration 136 may have
-- created that row long after the original purchase and must not extend access.
INSERT INTO paddle_fixed_term_entitlements
  (transaction_id, user_id, plan, starts_at, expires_at, status)
SELECT legacy.transaction_id,
       legacy.user_id,
       'lifetime',
       source.started_at,
       LEAST(source.started_at + INTERVAL '1 year', statement_timestamp() + INTERVAL '1 year'),
       'active'
FROM paddle_lifetime_entitlements AS legacy
JOIN LATERAL (
  SELECT COALESCE(
    (SELECT event.occurred_at
       FROM paddle_transaction_events AS event
      WHERE event.transaction_id = legacy.transaction_id
        AND event.user_id = legacy.user_id
        AND event.plan = 'lifetime'
        AND event.status = 'completed'
        AND event.occurred_at IS NOT NULL
      ORDER BY event.occurred_at DESC, event.received_at DESC
      LIMIT 1),
    (SELECT history.updated_at
       FROM paddle_checkout_attempt_history AS history
      WHERE history.transaction_id = legacy.transaction_id
        AND history.user_id = legacy.user_id
        AND history.plan = 'lifetime'
        AND history.status = 'linked'
      ORDER BY history.archived_at DESC
      LIMIT 1),
    (SELECT attempt.updated_at
       FROM paddle_checkout_attempts AS attempt
      WHERE attempt.transaction_id = legacy.transaction_id
        AND attempt.user_id = legacy.user_id
        AND attempt.plan = 'lifetime'
        AND attempt.status = 'linked'
      LIMIT 1)
  ) AS started_at
) AS source ON source.started_at IS NOT NULL
WHERE legacy.status = 'active'
  AND source.started_at <= statement_timestamp() + INTERVAL '5 minutes'
ON CONFLICT (transaction_id) DO NOTHING;

-- Remove the perpetual projection. Only the converted, provider-backed fixed
-- term can continue granting access, and only until its original one-year end.
UPDATE users AS owner
SET premium_lifetime = FALSE,
    premium_until = CASE
      -- Preserve only a provider-confirmed active recurring billing period.
      -- A stale projection from an expired/canceled subscription must never
      -- extend a converted lifetime purchase beyond its fixed-term evidence.
      WHEN owner.paddle_subscription_id IS NOT NULL
        AND lower(COALESCE(owner.paddle_subscription_status, '')) IN ('active', 'trialing')
        THEN owner.premium_until
      ELSE (
        SELECT MAX(term.expires_at)
        FROM paddle_fixed_term_entitlements AS term
        WHERE term.user_id = owner.id
          AND term.status = 'active'
          AND term.expires_at > statement_timestamp()
      )
    END,
    updated_at = statement_timestamp()
WHERE owner.premium_lifetime IS TRUE
   OR owner.premium_until IS NOT NULL
   OR EXISTS (
     SELECT 1 FROM paddle_fixed_term_entitlements AS term
     WHERE term.user_id = owner.id AND term.status = 'active'
   );

-- The old lifetime provenance trigger validates live grant transitions
-- against every retained webhook. A policy conversion is not a new grant and
-- must remain possible even when later captured-payment evidence exists.
CREATE OR REPLACE FUNCTION require_paddle_lifetime_entitlement_owner_evidence()
RETURNS trigger LANGUAGE plpgsql AS $legacy_lifetime_policy$
DECLARE
  current_user_id UUID;
  current_status TEXT;
  current_revoke_reason TEXT;
  linked_owner_count INTEGER;
  matching_linked_owner BOOLEAN;
BEGIN
  SELECT user_id, status, revoke_reason
  INTO current_user_id, current_status, current_revoke_reason
  FROM paddle_lifetime_entitlements
  WHERE transaction_id = NEW.transaction_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF current_status = 'revoked' AND current_revoke_reason = 'max_duration_policy' THEN
    RETURN NULL;
  END IF;

  SELECT COUNT(DISTINCT (linked.user_id, linked.plan)),
         COALESCE(bool_or(linked.user_id = current_user_id AND linked.plan = 'lifetime'), FALSE)
  INTO linked_owner_count, matching_linked_owner
  FROM (
    SELECT user_id, plan
    FROM paddle_checkout_attempts
    WHERE transaction_id = NEW.transaction_id AND status = 'linked'
    UNION ALL
    SELECT user_id, plan
    FROM paddle_checkout_attempt_history
    WHERE transaction_id = NEW.transaction_id AND status = 'linked'
  ) AS linked;

  IF linked_owner_count <> 1 OR NOT matching_linked_owner THEN
    RAISE EXCEPTION 'Paddle lifetime entitlement requires one matching linked lifetime checkout owner'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM paddle_transaction_events AS event
    JOIN paddle_webhook_events AS webhook ON webhook.event_id = event.event_id
    WHERE event.transaction_id = NEW.transaction_id
      AND (
        event.status <> 'completed'
        OR webhook.event_type <> 'transaction.completed'
        OR (event.user_id IS NOT NULL AND event.user_id <> current_user_id)
        OR (event.plan IS NOT NULL AND event.plan <> 'lifetime')
      )
  ) THEN
    RAISE EXCEPTION 'Paddle lifetime entitlement conflicts with retained provider transaction history'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$legacy_lifetime_policy$;

-- Preserve the old immutable provenance rows, but mark the old lifetime
-- projection as superseded by the one-year maximum-duration policy.
UPDATE paddle_lifetime_entitlements
SET status = 'revoked',
    revoke_reason = 'max_duration_policy',
    updated_at = statement_timestamp()
WHERE status = 'active';

CREATE OR REPLACE FUNCTION guard_paddle_fixed_term_entitlement()
RETURNS trigger LANGUAGE plpgsql AS $fixed_term_entitlement$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Paddle fixed-term entitlement provenance cannot be deleted'
      USING ERRCODE = '55000';
  END IF;
  IF NEW.transaction_id IS DISTINCT FROM OLD.transaction_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.plan IS DISTINCT FROM OLD.plan
     OR NEW.starts_at IS DISTINCT FROM OLD.starts_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Paddle fixed-term entitlement identity and expiry are immutable'
      USING ERRCODE = '55000';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NOT (
       (OLD.status = 'active' AND NEW.status = 'revoked'
         AND NEW.revoke_reason IN ('paddle_full_refund', 'paddle_chargeback'))
       OR
       (OLD.status = 'revoked' AND OLD.revoke_reason = 'paddle_chargeback'
         AND NEW.status = 'active' AND NEW.revoke_reason IS NULL)
     ) THEN
    RAISE EXCEPTION 'invalid Paddle fixed-term entitlement transition'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$fixed_term_entitlement$;

CREATE TRIGGER paddle_fixed_term_entitlements_guard
  BEFORE UPDATE OR DELETE ON paddle_fixed_term_entitlements
  FOR EACH ROW EXECUTE FUNCTION guard_paddle_fixed_term_entitlement();

CREATE TRIGGER paddle_fixed_term_entitlements_no_truncate
  BEFORE TRUNCATE ON paddle_fixed_term_entitlements
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_evidence_truncate();

CREATE OR REPLACE FUNCTION require_paddle_fixed_term_entitlement_owner_evidence()
RETURNS trigger LANGUAGE plpgsql AS $fixed_term_owner$
DECLARE
  linked_owner_count INTEGER;
  matching_linked_owner BOOLEAN;
BEGIN
  SELECT COUNT(DISTINCT (linked.user_id, linked.plan)),
         COALESCE(bool_or(linked.user_id = NEW.user_id AND linked.plan = NEW.plan), FALSE)
  INTO linked_owner_count, matching_linked_owner
  FROM (
    SELECT user_id, plan
    FROM paddle_checkout_attempts
    WHERE transaction_id = NEW.transaction_id AND status = 'linked'
    UNION ALL
    SELECT user_id, plan
    FROM paddle_checkout_attempt_history
    WHERE transaction_id = NEW.transaction_id AND status = 'linked'
  ) AS linked;

  IF linked_owner_count <> 1 OR NOT matching_linked_owner THEN
    RAISE EXCEPTION 'Paddle fixed-term entitlement requires one matching linked checkout owner'
      USING ERRCODE = '23514';
  END IF;

  IF NOT (
    EXISTS (
      SELECT 1
      FROM paddle_transaction_events AS event
      JOIN paddle_webhook_events AS webhook ON webhook.event_id = event.event_id
      WHERE event.transaction_id = NEW.transaction_id
        AND event.user_id = NEW.user_id
        AND event.plan = NEW.plan
        AND event.status = 'completed'
        AND webhook.event_type = 'transaction.completed'
        AND event.occurred_at = NEW.starts_at
    )
    OR (
      NEW.plan = 'lifetime'
      AND EXISTS (
        SELECT 1 FROM paddle_lifetime_entitlements AS legacy
        WHERE legacy.transaction_id = NEW.transaction_id
          AND legacy.user_id = NEW.user_id
          AND legacy.status = 'revoked'
          AND legacy.revoke_reason = 'max_duration_policy'
      )
    )
  ) THEN
    RAISE EXCEPTION 'Paddle fixed-term entitlement requires matching completed transaction evidence'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$fixed_term_owner$;

CREATE CONSTRAINT TRIGGER paddle_fixed_term_entitlements_owner_evidence_guard
  AFTER INSERT OR UPDATE ON paddle_fixed_term_entitlements
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION require_paddle_fixed_term_entitlement_owner_evidence();

GRANT SELECT, INSERT, UPDATE ON paddle_fixed_term_entitlements TO vow_app_runtime;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON paddle_fixed_term_entitlements FROM vow_app_runtime;

COMMENT ON TABLE paddle_fixed_term_entitlements IS
  'Provider-backed one-time Premium purchases. Every term has immutable purchase start/expiry and is capped at one year; lifetime rows are historical labels converted to a maximum one-year term.';
