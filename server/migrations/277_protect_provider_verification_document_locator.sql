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

-- Reassigning a provider account while identity documents remain attached
-- would silently transfer the verification evidence to another user.
CREATE OR REPLACE FUNCTION prevent_provider_owner_change_with_documents()
RETURNS trigger
LANGUAGE plpgsql
AS $provider_owner_guard$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id AND EXISTS (
    SELECT 1
      FROM provider_verification_documents
     WHERE provider_id = OLD.id
  ) THEN
    RAISE EXCEPTION
      'provider ownership changes require purging attached verification documents'
      USING ERRCODE = '55000',
            CONSTRAINT = 'provider_verification_document_purge_required';
  END IF;
  RETURN NEW;
END;
$provider_owner_guard$;

DROP TRIGGER IF EXISTS partner_provider_owner_document_guard
  ON partner_providers;
CREATE TRIGGER partner_provider_owner_document_guard
  BEFORE UPDATE OF user_id ON partner_providers
  FOR EACH ROW
  EXECUTE FUNCTION prevent_provider_owner_change_with_documents();

COMMENT ON FUNCTION prevent_provider_owner_change_with_documents() IS
  'Prevents transferring a provider identity to another account while private verification documents remain attached.';

-- PostgreSQL's FK cascade path must not be the only line of defence for the
-- external object pointer. Reject deletion of the provider row itself while
-- documents remain, including when that provider row is deleted by a user
-- account's ON DELETE CASCADE. This makes the invariant explicit at the
-- parent boundary rather than relying on child-trigger behavior in a cascade.
CREATE OR REPLACE FUNCTION prevent_provider_delete_with_documents()
RETURNS trigger
LANGUAGE plpgsql
AS $provider_delete_guard$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM provider_verification_documents
     WHERE provider_id = OLD.id
  ) THEN
    RAISE EXCEPTION
      'provider deletion requires purging attached verification documents'
      USING ERRCODE = '55000',
            CONSTRAINT = 'provider_verification_document_purge_required';
  END IF;
  RETURN OLD;
END;
$provider_delete_guard$;

DROP TRIGGER IF EXISTS partner_provider_document_delete_guard
  ON partner_providers;
CREATE TRIGGER partner_provider_document_delete_guard
  BEFORE DELETE ON partner_providers
  FOR EACH ROW
  EXECUTE FUNCTION prevent_provider_delete_with_documents();

COMMENT ON FUNCTION prevent_provider_delete_with_documents() IS
  'Prevents direct or cascaded provider deletion while private verification document pointers remain.';
