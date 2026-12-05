-- Correct historical terminology: these UUID snapshots preserve the exact
-- users.id value. They are immutable, but not opaque or pseudonymous.
-- This migration changes comments only; no safety/financial evidence is altered.

COMMENT ON COLUMN public.user_reports.reporter_ref IS
  'Exact immutable copy of the original users.id UUID for the reporter. No FK, but still directly linkable personal data; not opaque, hashed or pseudonymized.';

COMMENT ON COLUMN public.user_reports.reported_user_ref IS
  'Exact immutable copy of the original users.id UUID for the reported account. No FK, but still directly linkable personal data; not opaque, hashed or pseudonymized.';

COMMENT ON COLUMN public.moderation_audit_log.moderator_ref IS
  'Exact immutable copy of the original moderator users.id UUID. No FK after account erasure, but still directly linkable personal data; not an opaque or pseudonymous actor reference.';

COMMENT ON COLUMN public.moderation_audit_log.details IS
  'Append-only moderation context. Some event types include targetUserId as the exact users.id UUID, which remains directly linkable personal data; do not treat this JSON field as anonymized evidence.';

COMMENT ON COLUMN public.moderation_audit_log.target_id IS
  'Target resource identifier stored as text. For target_type=user_report this is the report UUID, which links to retained report evidence and its direct reporter/target UUID snapshots; it is not an anonymous identifier.';
