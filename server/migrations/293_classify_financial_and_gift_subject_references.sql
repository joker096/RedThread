-- Classify retained financial and gift-operation references accurately.
-- These comments do not rewrite, unlink, pseudonymize, or delete evidence.
-- Any replacement with irreversible subject references requires a separate
-- approved retention policy and verified replay/reconciliation compatibility.

COMMENT ON COLUMN public.users.paddle_customer_id IS
  'Paddle provider customer identifier. Not a Vow account UUID, but directly linkable to the account through Paddle and retained for billing reconciliation; treat as personal data, not an anonymous token.';

COMMENT ON COLUMN public.users.paddle_subscription_id IS
  'Paddle provider subscription identifier. Not a Vow account UUID, but directly linkable to the account and its recurring billing history; retain until provider cancellation and financial reconciliation obligations are complete.';

COMMENT ON COLUMN public.paddle_checkout_attempts.user_id IS
  'Direct Vow users.id UUID identifying the checkout-attempt owner. This is not a pseudonym; the checkout-attempt row is operational billing state and must not be treated as an anonymized financial record.';

COMMENT ON COLUMN public.paddle_checkout_attempt_history.user_id IS
  'Direct Vow users.id UUID snapshot identifying the historical checkout-attempt owner. Linkable personal data, not an irreversible subject reference; preserve transaction ownership evidence until approved financial retention and reconciliation permit a separately reviewed transformation.';

COMMENT ON COLUMN public.paddle_transaction_events.user_id IS
  'Nullable direct Vow users.id UUID for the verified transaction owner. A retained tombstone reference is intentionally linkable financial-audit evidence, not an opaque pseudonym; NULL is reserved for genuinely unlinked or ambiguous provider ownership.';

COMMENT ON COLUMN public.paddle_fixed_term_entitlements.user_id IS
  'Direct Vow users.id UUID identifying the beneficiary of a Paddle fixed-term entitlement. It is required for entitlement recomputation and refund/chargeback reconciliation and is not pseudonymized.';

COMMENT ON COLUMN public.paddle_lifetime_entitlements.user_id IS
  'Direct Vow users.id UUID retained for legacy Paddle entitlement reconciliation. This legacy evidence does not grant perpetual Premium; its subject link remains personal data until the historical billing obligation is reconciled under an approved retention policy.';

COMMENT ON COLUMN public.paddle_adjustment_reconciliation_cases.resolved_by_ref IS
  'Direct operator users.id UUID for a manually resolved Paddle adjustment case. NULL for automatic provider-link resolution. This is an attributable operator identifier, not a pseudonym.';

COMMENT ON COLUMN public.gift_delivery_orders.sender_id IS
  'Direct Vow users.id UUID of the gift sender. Retained with immutable order, payment and delivery evidence; not an opaque or pseudonymous subject reference.';

COMMENT ON COLUMN public.gift_delivery_orders.recipient_id IS
  'Direct Vow users.id UUID of the gift recipient. Retained with immutable consent, payment and delivery evidence; not an opaque or pseudonymous subject reference.';

COMMENT ON COLUMN public.gift_delivery_orders.match_id IS
  'Vow match UUID linking this order to the relationship record and its participants. It is a relationship locator, not an anonymous subject reference; access and retention must account for both participants.';

COMMENT ON COLUMN public.gift_address_draft_consent_events.recipient_user_id IS
  'Direct Vow users.id UUID identifying the recipient whose temporary address-processing consent is recorded. Append-only consent evidence remains linkable personal data; do not remove it to simulate anonymization.';

COMMENT ON COLUMN public.gift_address_draft_consent_events.actor_user_id IS
  'Live direct Vow users.id UUID for the consent-event actor; the immutable actor_ref snapshot remains after the live FK is nulled.';

COMMENT ON COLUMN public.gift_delivery_order_events.actor_user_id IS
  'Live direct Vow users.id UUID for the gift-order event actor; the immutable actor_ref snapshot remains after the live FK is nulled.';

COMMENT ON COLUMN public.gift_address_vault_access_events.actor_user_id IS
  'Live direct Vow users.id UUID for the vault-access event actor; the immutable actor_ref snapshot remains after the live FK is nulled.';
