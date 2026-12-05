-- The API runtime has broad DML access for ordinary application workflows.
-- It must never be able to promote an account by issuing SQL directly: all
-- current registrations use the member default and no application role-change
-- workflow is defined. Role grants/revocations remain an out-of-band operator
-- action performed by the database owner.
CREATE OR REPLACE FUNCTION public.prevent_runtime_user_role_change()
RETURNS trigger
LANGUAGE plpgsql
AS $guard$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role
     AND pg_has_role(session_user, 'vow_app_runtime', 'MEMBER') THEN
    RAISE EXCEPTION 'application runtime cannot change account roles'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$guard$;

DROP TRIGGER IF EXISTS users_runtime_role_change_guard ON public.users;
CREATE TRIGGER users_runtime_role_change_guard
  BEFORE UPDATE OF role ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_runtime_user_role_change();

COMMENT ON FUNCTION public.prevent_runtime_user_role_change() IS
  'Prevents the shared API/background runtime login from changing users.role through direct SQL. Role grants and revocations are database-operator actions; registrations retain the member default.';
