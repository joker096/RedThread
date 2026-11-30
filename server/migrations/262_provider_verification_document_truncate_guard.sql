-- Row-level DELETE guards do not run for TRUNCATE. A direct TRUNCATE or
-- TRUNCATE ... CASCADE could otherwise erase the only metadata pointer to
-- private provider-verification objects before physical deletion is verified.
CREATE OR REPLACE FUNCTION prevent_provider_verification_document_truncate()
RETURNS trigger
LANGUAGE plpgsql
AS $provider_document_truncate$
BEGIN
  RAISE EXCEPTION
    'provider verification document truncation requires a verified physical purge workflow'
    USING ERRCODE = '55000',
          CONSTRAINT = 'provider_verification_document_purge_required';
END;
$provider_document_truncate$;

DROP TRIGGER IF EXISTS provider_verification_documents_no_truncate
  ON provider_verification_documents;
CREATE TRIGGER provider_verification_documents_no_truncate
  BEFORE TRUNCATE ON provider_verification_documents
  FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_provider_verification_document_truncate();

-- Protect the parent as well: TRUNCATE partner_providers CASCADE must not
-- bypass the child document guard or erase provider ownership provenance.
DROP TRIGGER IF EXISTS partner_providers_no_truncate ON partner_providers;
CREATE TRIGGER partner_providers_no_truncate
  BEFORE TRUNCATE ON partner_providers
  FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_provider_verification_document_truncate();

COMMENT ON FUNCTION prevent_provider_verification_document_truncate() IS
  'Blocks direct and cascading TRUNCATE of provider identities/document pointers until a durable physical-purge workflow has verified object deletion.';
