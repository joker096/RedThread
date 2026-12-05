-- Migration 291 corrected the Didit erasure-job comment, but the append-only
-- provider receipt tables and reservation ledger also retain the same direct
-- account UUID. Correct every related schema comment without changing evidence,
-- identifiers, constraints, retention, or worker behavior.
COMMENT ON TABLE public.identity_verification_erasure_session_receipts IS
  'Append-only Didit session-erasure evidence. vendor_data is the original Vow users.id UUID and remains directly linkable personal data; session_id is a provider-side session locator. Neither field is an opaque subject pseudonym. Restrict access and apply an approved retention schedule.';

COMMENT ON COLUMN public.identity_verification_erasure_session_receipts.vendor_data IS
  'Original Vow users.id UUID sent to Didit as vendor_data. Directly linkable personal data, not an opaque or pseudonymous identifier.';

COMMENT ON COLUMN public.identity_verification_erasure_session_receipts.session_id IS
  'Didit provider session identifier required to correlate the deletion instruction and absence receipt. It is a provider-object locator, not a Vow subject pseudonym; in combination with vendor_data it identifies the verification subject.';

COMMENT ON TABLE public.identity_verification_erasure_user_receipts IS
  'Append-only Didit User-deletion evidence. vendor_data is the original Vow users.id UUID and remains directly linkable personal data; instruction_id and provider_deleted_count are operation evidence, not anonymization. Restrict access and apply an approved retention schedule.';

COMMENT ON COLUMN public.identity_verification_erasure_user_receipts.vendor_data IS
  'Original Vow users.id UUID sent to Didit as vendor_data. Directly linkable personal data, not opaque vendor data or a pseudonymous identifier.';

COMMENT ON COLUMN public.identity_verification_erasure_user_receipts.instruction_id IS
  'Stable Didit privacy-erasure instruction reference used for provider-side idempotency and audit correlation; it does not replace or anonymize vendor_data.';

COMMENT ON TABLE public.identity_verification_session_reservations IS
  'Didit session-creation reservation and reconciliation ledger. user_id is the original Vow users.id UUID and directly identifies the account; provider_session_id is a provider-object locator. Retain unresolved reservations until provider-side outcome is confirmed; restrict access and apply an approved retention schedule.';

COMMENT ON COLUMN public.identity_verification_session_reservations.user_id IS
  'Original Vow users.id UUID used as Didit vendor_data. Directly linkable personal data, not an opaque reservation subject reference.';

COMMENT ON COLUMN public.identity_verification_session_reservations.provider_session_id IS
  'Didit provider session locator. It is not a Vow user identifier by itself, but is linkable to the subject through this reservation and the associated user_id.';

COMMENT ON VIEW public.didit_erasure_created_session_locators IS
  'Worker-only projection of directly linkable Didit session locators. user_id remains the original Vow users.id UUID; this view is restricted to the Didit erasure worker and is not an anonymized export.';
