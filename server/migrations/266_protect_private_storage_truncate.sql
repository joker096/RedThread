-- Never allow bulk truncation to erase outstanding private-media purge
-- obligations or to remove encrypted address payloads without their paired
-- consent/order-pointer transition.
DO $privacy_storage_truncate_guards$
DECLARE
  table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'private_photo_purge_queue',
    'private_voice_intro_purge_queue',
    'gift_address_drafts',
    'gift_address_vault_entries'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I',
      table_name || '_no_truncate', table_name);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION prevent_evidence_truncate()',
      table_name || '_no_truncate', table_name
    );
  END LOOP;
END;
$privacy_storage_truncate_guards$;

COMMENT ON FUNCTION prevent_evidence_truncate() IS
  'Blocks TRUNCATE on financial, moderation, gift, consent, identity, privacy-recovery and private-storage obligation tables because row-level mutation triggers do not cover TRUNCATE.';
