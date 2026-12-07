-- migrations/124_catalogue_favourites.sql
-- Favourites, the "All off" tick and one call to reorder the device catalogue.
--
--   favourite           the device is on the family's favourites list (the
--                       Home menu shows those first). Family-wide, like the
--                       rest of the row: every screen in the house sees the
--                       same favourites.
--   favourite_position  its place on that list; NULL when it is not a
--                       favourite. Its own column rather than `position`,
--                       so reordering favourites never reshuffles the full
--                       device list and the other way round.
--   all_off             a switch the room screen's "All off" also turns off.
--                       Lights are always in All off and never need the tick;
--                       the API refuses it on anything but a switch.* row. A
--                       socket that runs the fridge must never go off with
--                       the lights, so a switch is out until someone ticks it.
--
-- Additive: an older image neither names nor needs these columns, and every
-- one has a default (or is nullable), so its INSERTs still work.
--
-- No trigger here: catalogue_items already streams through the change feed
-- (084_change_feed.sql), and a new column rides along with the row.

ALTER TABLE public.catalogue_items
  ADD COLUMN IF NOT EXISTS favourite BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.catalogue_items
  ADD COLUMN IF NOT EXISTS favourite_position INTEGER;
ALTER TABLE public.catalogue_items
  ADD COLUMN IF NOT EXISTS all_off BOOLEAN NOT NULL DEFAULT false;

-- Rewrite one list's order in one statement.
--
-- POST /api/catalogue/reorder calls this with the session's family and the ids
-- in their new order; each id's position (or favourite_position) becomes its
-- index in the array. A drag that moves one row changes the index of every row
-- between its old and new place, and writing those one PATCH at a time leaves
-- the list half-sorted when the third of seven requests fails, or when a second
-- screen reorders at the same moment. One UPDATE is all or nothing.
--
-- It refuses the whole list (SQLSTATE 22023, which the route answers with 400)
-- when any id is not one of the family's rows, appears twice, or, for the
-- favourites list, is not a favourite: a list that names a row it should not
-- is a list the caller got wrong, and applying the rest of it would be a guess.
--
-- SECURITY INVOKER: it runs with the caller's rights. Only the service role may
-- call it (below), and the family it touches is the one the route took from the
-- session, never from the request body.
CREATE OR REPLACE FUNCTION public.catalogue_reorder(p_family_id UUID, p_list TEXT, p_ids UUID[])
RETURNS INTEGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  wanted INTEGER := coalesce(array_length(p_ids, 1), 0);
  matched INTEGER;
  changed INTEGER;
BEGIN
  IF p_family_id IS NULL OR p_list IS NULL OR p_list NOT IN ('devices', 'favourites') THEN
    RAISE EXCEPTION 'catalogue_reorder: unknown list %', p_list USING ERRCODE = '22023';
  END IF;
  IF wanted = 0 OR array_position(p_ids, NULL) IS NOT NULL
     OR (SELECT count(DISTINCT x) FROM unnest(p_ids) x) <> wanted THEN
    RAISE EXCEPTION 'catalogue_reorder: ids must be distinct and non-empty' USING ERRCODE = '22023';
  END IF;

  -- FOR UPDATE: a concurrent favourite toggle waits instead of slipping a row
  -- out of the list between this check and the UPDATE.
  SELECT count(*) INTO matched FROM (
    SELECT 1 FROM public.catalogue_items c
     WHERE c.family_id = p_family_id
       AND c.id = ANY (p_ids)
       AND (p_list = 'devices' OR c.favourite)
     FOR UPDATE
  ) locked;
  IF matched <> wanted THEN
    RAISE EXCEPTION 'catalogue_reorder: % of % ids are not in the family''s % list', wanted - matched, wanted, p_list
      USING ERRCODE = '22023';
  END IF;

  IF p_list = 'devices' THEN
    UPDATE public.catalogue_items c
       SET position = o.ord - 1
      FROM unnest(p_ids) WITH ORDINALITY AS o(id, ord)
     WHERE c.id = o.id AND c.family_id = p_family_id;
  ELSE
    UPDATE public.catalogue_items c
       SET favourite_position = o.ord - 1
      FROM unnest(p_ids) WITH ORDINALITY AS o(id, ord)
     WHERE c.id = o.id AND c.family_id = p_family_id AND c.favourite;
  END IF;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed;
END $$;

-- Only the service role, as 117 and 123 do for theirs: the function takes a
-- family id as an argument, so a browser role must never reach it.
REVOKE ALL ON FUNCTION public.catalogue_reorder(UUID, TEXT, UUID[]) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.catalogue_reorder(UUID, TEXT, UUID[]) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.catalogue_reorder(UUID, TEXT, UUID[]) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.catalogue_reorder(UUID, TEXT, UUID[]) TO service_role;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
