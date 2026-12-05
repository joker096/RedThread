-- Bind every human moderation audit actor to a live, active privileged account.
-- The opaque snapshot may never be supplied independently of the live FK:
-- otherwise a runtime INSERT could forge moderator_ref while moderator_id is NULL.
CREATE OR REPLACE FUNCTION public.snapshot_moderation_audit_moderator()
RETURNS trigger
LANGUAGE plpgsql
AS $moderation_actor_snapshot$
DECLARE
  actor_role TEXT;
  actor_status TEXT;
BEGIN
  IF NEW.moderator_id IS NULL THEN
    IF NEW.moderator_ref IS NOT NULL THEN
      RAISE EXCEPTION 'moderation audit actor snapshot requires a live moderator reference'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.action NOT IN ('photo_ai_approved', 'photo_ai_rejected') THEN
      RAISE EXCEPTION 'actorless moderation audit is restricted to automated photo screening'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.action IN ('photo_ai_approved', 'photo_ai_rejected') THEN
    RAISE EXCEPTION 'automated photo screening events cannot claim a human moderator'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.moderator_ref IS NOT NULL
     AND NEW.moderator_ref IS DISTINCT FROM NEW.moderator_id THEN
    RAISE EXCEPTION 'moderation audit moderator snapshot must match its live reference'
      USING ERRCODE = '23514';
  END IF;

  SELECT role, status
    INTO actor_role, actor_status
    FROM public.users
   WHERE id = NEW.moderator_id
   FOR SHARE;

  IF NOT FOUND
     OR actor_status IS DISTINCT FROM 'active'
     OR actor_role IS NULL
     OR actor_role NOT IN ('admin', 'moderator') THEN
    RAISE EXCEPTION 'moderation audit actor must be an active admin or moderator'
      USING ERRCODE = '42501';
  END IF;

  NEW.moderator_ref := NEW.moderator_id;
  RETURN NEW;
END;
$moderation_actor_snapshot$;

COMMENT ON FUNCTION public.snapshot_moderation_audit_moderator() IS
  'Binds human moderation audit provenance to an active admin/moderator row under a row lock; actorless automated events cannot supply a forged moderator_ref.';

DROP TRIGGER IF EXISTS moderation_audit_actor_snapshot ON public.moderation_audit_log;
CREATE TRIGGER moderation_audit_actor_snapshot
  BEFORE INSERT ON public.moderation_audit_log
  FOR EACH ROW
  EXECUTE FUNCTION public.snapshot_moderation_audit_moderator();
