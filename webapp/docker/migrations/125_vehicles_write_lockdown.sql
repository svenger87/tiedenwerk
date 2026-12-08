-- migrations/125_vehicles_write_lockdown.sql — close the browser's write path
-- to `vehicles`. 049_row_level_security.sql gave the table a FOR ALL policy
-- scoped to the family, and the default grants were never revoked, so any
-- family token — every screen of the household, a child's phone included —
-- could INSERT, UPDATE or DELETE its family's cars straight through
-- /rest/v1, past /api/vehicles.
--
-- Since 1.52 a car's config decides whether the screens and the assistant may
-- unlock it, run its climate or start charging (`allow_control`), and which
-- of its entities the server refuses commands to while that is off. Changing
-- either, or deleting a car the server guards, needs the settings PIN in
-- PATCH/POST/DELETE /api/vehicles. A direct write would switch control on,
-- or take the car's lock out of the guard, without it.
--
-- Every write in the app already goes through /api/vehicles, which uses the
-- service role, so nothing the app does changes. SELECT stays granted (the
-- change feed and any direct read are unaffected); only the write path
-- closes. An older image or a stale tab writing directly gets "permission
-- denied" (42501).
--
-- Additive (nothing is removed but privileges) and idempotent: a REVOKE of
-- what is already revoked is a no-op.

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE INSERT, UPDATE, DELETE ON public.vehicles FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE INSERT, UPDATE, DELETE ON public.vehicles FROM authenticated;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
