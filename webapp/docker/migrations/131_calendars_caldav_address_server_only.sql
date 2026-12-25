-- A CalDAV calendar's address is written by the server only.
--
-- The browser edits calendars directly through /rest/v1 (a name, a colour, a
-- person, an ICS address, a new local calendar), so `calendars` keeps its
-- write grants. caldav_url and caldav_server_url are set by the server only,
-- through /api/caldav/calendars and the service role, and a CalDAV calendar
-- keeps its id. The database holds that rule: anon and authenticated are
-- refused with 42501, as a missing grant is.
--
-- A trigger rather than column grants: a column-level REVOKE does nothing
-- while the table-level grant stands, and listing every other column would
-- break the next column added.
--
-- SECURITY INVOKER on purpose: current_user is then the role the statement
-- runs as. The service role (the app's routes, sync, import), migrations and
-- a restore pass; so does any browser write that leaves these alone, a
-- SELECT-and-write-back of the same row included.
--
-- Additive and idempotent: CREATE OR REPLACE, and the trigger dropped and
-- made again.

CREATE OR REPLACE FUNCTION public.calendars_caldav_address_server_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.caldav_url IS NOT NULL OR NEW.caldav_server_url IS NOT NULL THEN
      RAISE EXCEPTION 'a CalDAV address is set by the server only' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.caldav_url IS DISTINCT FROM OLD.caldav_url
     OR NEW.caldav_server_url IS DISTINCT FROM OLD.caldav_server_url
     OR (NEW.id IS DISTINCT FROM OLD.id
         AND (OLD.caldav_url IS NOT NULL OR OLD.caldav_server_url IS NOT NULL)) THEN
    RAISE EXCEPTION 'a CalDAV address is changed by the server only' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS calendars_caldav_address_server_only ON public.calendars;
CREATE TRIGGER calendars_caldav_address_server_only
  BEFORE INSERT OR UPDATE ON public.calendars
  FOR EACH ROW EXECUTE FUNCTION public.calendars_caldav_address_server_only();
