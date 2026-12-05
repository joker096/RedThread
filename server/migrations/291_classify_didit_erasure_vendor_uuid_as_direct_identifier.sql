-- The original migration described vendor_data as "opaque". It is the exact
-- Vow users.id UUID sent to Didit, so it remains a directly linkable identifier
-- after the local users row is tombstoned or physically removed. Correct the
-- schema documentation without changing the durable erasure evidence itself.
COMMENT ON TABLE identity_verification_erasure_jobs IS
  'Durable Didit privacy-erasure saga. vendor_data is the original Vow users.id UUID sent to Didit and remains directly linkable personal data after local account deletion. The table intentionally has no FK to users so the external erasure obligation and provider receipts survive local account deletion; restrict access and apply an approved retention schedule.';

COMMENT ON COLUMN identity_verification_erasure_jobs.vendor_data IS
  'Original Vow users.id UUID sent to Didit as vendor_data. Directly linkable personal data, not an opaque or pseudonymous identifier; retained only to reconcile and evidence provider erasure.';
