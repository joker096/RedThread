-- The provider-document purge workflow is not implemented yet. In addition to
-- blocking DELETE/TRUNCATE, keep the external-object locator and its ownership
-- edge immutable: changing either would orphan the old private object just as
-- surely as deleting the metadata row.
CREATE OR REPLACE FUNCTION prevent_provider_verification_document_locator_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $provider_document_locator_guard$
BEGIN
  IF NEW.provider_id IS DISTINCT FROM OLD.provider_id OR
     NEW.private_storage_key IS DISTINCT FROM OLD.private_storage_key THEN
    RAISE EXCEPTION
      'provider verification document locator changes require a verified physical purge workflow'
      USING ERRCODE = '55000',
            CONSTRAINT = 'provider_verification_document_purge_required';
  END IF;
  RETURN NEW;
END;
$provider_document_locator_guard$;

DROP TRIGGER IF EXISTS provider_verification_document_locator_guard
  ON provider_verification_documents;
CREATE TRIGGER provider_verification_document_locator_guard
  BEFORE UPDATE OF provider_id, private_storage_key
  ON provider_verification_documents
  FOR EACH ROW
  EXECUTE FUNCTION prevent_provider_verification_document_locator_mutation();

COMMENT ON FUNCTION prevent_provider_verification_document_locator_mutation() IS
  'Fail-closed guard: provider document storage keys and owner links cannot change until the previous external object can be durably queued and physically purged.';
