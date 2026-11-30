-- Privacy-recovery staging, receipts and ACK queues are durable evidence.
-- Row-level immutability does not protect them from TRUNCATE (including
-- TRUNCATE ... CASCADE), which could otherwise silently discard unacknowledged
-- privacy events or the only local proof of replay and physical purge.
DO $privacy_recovery_truncate_guards$
DECLARE
  table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'privacy_recovery_events',
    'privacy_recovery_replay_receipts',
    'privacy_recovery_replay_effects',
    'privacy_recovery_replay_purge_obligations',
    'privacy_recovery_replay_purge_completions',
    'privacy_recovery_ledger_outbox',
    'privacy_recovery_operations',
    'privacy_recovery_ledger_intents'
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
$privacy_recovery_truncate_guards$;

COMMENT ON FUNCTION prevent_evidence_truncate() IS
  'Blocks TRUNCATE on financial, moderation, gift, consent, identity and privacy-recovery evidence/queue tables because row-level mutation triggers do not cover TRUNCATE.';
