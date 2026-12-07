-- Preserve L3 workflow/decision history when the account-erasure route
-- removes a media-free submission or a physical purge removes its parent rows.
-- The event ledger is audit evidence: keep immutable identity snapshots and
-- clear only nullable live FKs through PostgreSQL referential actions.

ALTER TABLE public.identity_l3_decision_events
  ADD COLUMN submission_ref UUID,
  ADD COLUMN user_ref UUID;

UPDATE public.identity_l3_decision_events
   SET submission_ref = submission_id,
       user_ref = user_id;

DO $l3_decision_snapshot_preflight$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.identity_l3_decision_events
     WHERE submission_id IS NULL OR user_id IS NULL
        OR submission_ref IS NULL OR user_ref IS NULL
        OR submission_ref <> submission_id OR user_ref <> user_id
  ) THEN
    RAISE EXCEPTION 'L3 decision event identity snapshots could not be established'
      USING ERRCODE = '23514';
  END IF;
END;
$l3_decision_snapshot_preflight$;

ALTER TABLE public.identity_l3_decision_events
  ALTER COLUMN submission_ref SET NOT NULL,
  ALTER COLUMN user_ref SET NOT NULL,
  ALTER COLUMN submission_id DROP NOT NULL,
  ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE public.identity_l3_decision_events
  DROP CONSTRAINT identity_l3_decision_events_submission_id_fkey,
  DROP CONSTRAINT identity_l3_decision_events_user_id_fkey,
  ADD CONSTRAINT identity_l3_decision_events_submission_id_fkey
    FOREIGN KEY (submission_id) REFERENCES public.identity_l3_submissions(id) ON DELETE SET NULL,
  ADD CONSTRAINT identity_l3_decision_events_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;

-- The original CHECK expressions compared a reviewer to the live subject FK.
-- After SET NULL, use the immutable subject snapshot instead.
DO $l3_decision_checks$
DECLARE
  constraint_name TEXT;
BEGIN
  FOR constraint_name IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.identity_l3_decision_events'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%actor_user_id%'
       AND pg_get_constraintdef(oid) LIKE '%user_id%'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.identity_l3_decision_events DROP CONSTRAINT %I',
      constraint_name
    );
  END LOOP;
END;
$l3_decision_checks$;

ALTER TABLE public.identity_l3_decision_events
  ADD CONSTRAINT identity_l3_decision_events_decision_actor_snapshot_check
    CHECK (
      event_type NOT IN ('approved', 'rejected')
      OR (actor_user_id IS NOT NULL AND actor_user_id <> user_ref)
    ),
  ADD CONSTRAINT identity_l3_decision_events_revocation_actor_snapshot_check
    CHECK (event_type <> 'revoked' OR actor_user_id IS NULL OR actor_user_id <> user_ref);

CREATE INDEX identity_l3_decision_events_submission_ref_idx
  ON public.identity_l3_decision_events(submission_ref, occurred_at, id);
CREATE INDEX identity_l3_decision_events_user_ref_idx
  ON public.identity_l3_decision_events(user_ref, occurred_at DESC);

CREATE OR REPLACE FUNCTION public.snapshot_identity_l3_decision_event_refs()
RETURNS trigger
LANGUAGE plpgsql
AS $l3_decision_snapshot$
BEGIN
  IF NEW.submission_id IS NULL OR NEW.user_id IS NULL THEN
    RAISE EXCEPTION 'new L3 decision events require live submission and user references'
      USING ERRCODE = '23502';
  END IF;
  IF NEW.submission_ref IS NOT NULL
     AND NEW.submission_ref IS DISTINCT FROM NEW.submission_id THEN
    RAISE EXCEPTION 'L3 decision submission snapshot must match its live reference'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.user_ref IS NOT NULL
     AND NEW.user_ref IS DISTINCT FROM NEW.user_id THEN
    RAISE EXCEPTION 'L3 decision user snapshot must match its live reference'
      USING ERRCODE = '23514';
  END IF;
  NEW.submission_ref := NEW.submission_id;
  NEW.user_ref := NEW.user_id;
  RETURN NEW;
END;
$l3_decision_snapshot$;

DROP TRIGGER IF EXISTS identity_l3_decision_events_snapshot_refs
  ON public.identity_l3_decision_events;
CREATE TRIGGER identity_l3_decision_events_snapshot_refs
  BEFORE INSERT ON public.identity_l3_decision_events
  FOR EACH ROW EXECUTE FUNCTION public.snapshot_identity_l3_decision_event_refs();

CREATE OR REPLACE FUNCTION public.prevent_identity_l3_decision_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $l3_append$
DECLARE
  new_values JSONB;
  old_values JSONB;
BEGIN
  -- DELETE is never a valid cleanup path for this append-only evidence ledger.
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'identity L3 decision events are append-only'
      USING ERRCODE = '55000';
  END IF;

  new_values := to_jsonb(NEW);
  old_values := to_jsonb(OLD);

  -- Permit only PostgreSQL's nested ON DELETE SET NULL actions to clear the
  -- live submission/user FKs. JSON access keeps this trigger safe in generic
  -- trigger tests and avoids dereferencing absent NEW fields for other tables.
  IF TG_OP = 'UPDATE'
     AND pg_trigger_depth() > 1
     AND new_values ? 'submission_id'
     AND new_values ? 'user_id'
     AND (
       new_values->'submission_id' IS NOT DISTINCT FROM old_values->'submission_id'
       OR (old_values->'submission_id' <> 'null'::jsonb
           AND new_values->'submission_id' = 'null'::jsonb)
     )
     AND (
       new_values->'user_id' IS NOT DISTINCT FROM old_values->'user_id'
       OR (old_values->'user_id' <> 'null'::jsonb
           AND new_values->'user_id' = 'null'::jsonb)
     )
     AND (
       new_values->'submission_id' IS DISTINCT FROM old_values->'submission_id'
       OR new_values->'user_id' IS DISTINCT FROM old_values->'user_id'
     )
     AND (new_values - 'submission_id' - 'user_id')
         = (old_values - 'submission_id' - 'user_id') THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'identity L3 decision events are append-only'
    USING ERRCODE = '55000';
END;
$l3_append$;

COMMENT ON COLUMN public.identity_l3_decision_events.submission_ref IS
  'Immutable UUID snapshot of the original L3 submission; retained after the live submission FK is nulled during account erasure.';
COMMENT ON COLUMN public.identity_l3_decision_events.user_ref IS
  'Immutable UUID snapshot of the original applicant; retained after the live user FK is nulled during account erasure.';
COMMENT ON TABLE public.identity_l3_decision_events IS
  'Append-only L3 workflow/decision audit. Live submission/user FKs may be nulled by PostgreSQL referential actions; immutable UUID snapshots preserve provenance.';
