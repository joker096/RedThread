-- A provider account can own provider rows, but the current FK from
-- partner_providers.user_id to users.id is restrictive rather than cascading.
-- Give account deletion the same explicit privacy error as direct provider
-- deletion instead of leaking an incidental FK violation to callers/tests.
CREATE OR REPLACE FUNCTION prevent_user_delete_with_provider_documents()
RETURNS trigger
LANGUAGE plpgsql
AS $provider_user_delete_guard$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM partner_providers AS provider
      JOIN provider_verification_documents AS document
        ON document.provider_id = provider.id
     WHERE provider.user_id = OLD.id
  ) THEN
    RAISE EXCEPTION
      'provider account deletion requires purging attached verification documents'
      USING ERRCODE = '55000',
            CONSTRAINT = 'provider_verification_document_purge_required';
  END IF;
  RETURN OLD;
END;
$provider_user_delete_guard$;

DROP TRIGGER IF EXISTS users_provider_document_delete_guard ON users;
CREATE TRIGGER users_provider_document_delete_guard
  BEFORE DELETE ON users
  FOR EACH ROW
  EXECUTE FUNCTION prevent_user_delete_with_provider_documents();

COMMENT ON FUNCTION prevent_user_delete_with_provider_documents() IS
  'Prevents deleting a provider account while its provider rows retain private verification document pointers.';
