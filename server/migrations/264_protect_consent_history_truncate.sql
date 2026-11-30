-- These consent-event tables were created after the original evidence
-- TRUNCATE guard set. Their row-level append-only rules do not fire for
-- TRUNCATE, which must never erase the audit history in bulk.
DROP TRIGGER IF EXISTS ad_consent_history_no_truncate ON ad_consent_history;
CREATE TRIGGER ad_consent_history_no_truncate
  BEFORE TRUNCATE ON ad_consent_history
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_evidence_truncate();

DROP TRIGGER IF EXISTS profile_voice_intro_consent_events_no_truncate
  ON profile_voice_intro_consent_events;
CREATE TRIGGER profile_voice_intro_consent_events_no_truncate
  BEFORE TRUNCATE ON profile_voice_intro_consent_events
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_evidence_truncate();

COMMENT ON TRIGGER ad_consent_history_no_truncate ON ad_consent_history IS
  'Prevents TRUNCATE from bypassing append-only ad-consent history protections.';
COMMENT ON TRIGGER profile_voice_intro_consent_events_no_truncate
  ON profile_voice_intro_consent_events IS
  'Prevents TRUNCATE from bypassing immutable voice-introduction consent history protections.';
