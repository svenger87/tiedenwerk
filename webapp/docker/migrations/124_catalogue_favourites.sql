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

-- A favourite always has a place on the list, and only a favourite has one.
-- The API keeps the two in step; this keeps a hand edit or a later route from
-- leaving a favourite nowhere on the list. Every existing row has the defaults
-- (false, NULL), so the constraint is valid as it is added.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'catalogue_items_favourite_position'
       AND conrelid = 'public.catalogue_items'::regclass
  ) THEN
    ALTER TABLE public.catalogue_items
      ADD CONSTRAINT catalogue_items_favourite_position
      CHECK (favourite = (favourite_position IS NOT NULL));
  END IF;
END $$;

-- Rewrite one list's order in one statement.
--
-- POST /api/catalogue/reorder calls this with the session's family and the ids
-- in their new order; each id's position (or favourite_position) becomes its
-- index in the array. A drag that moves one row changes the index of every row
-- between its old and new place, and writing those one PATCH at a time leaves
-- the list half-sorted when the third of seven requests fails, or when a second
-- screen reorders at the same moment. One UPDATE is all or nothing.
--
-- The list must be complete, so the result has no two rows on one place and
-- no gap:
--   favourites  every favourite of the family, and nothing else;
--   devices     every row of one room (rows with no room are one group), and
--               nothing else. Devices are sorted within their room.
-- Anything else (an id that is not the family's, one that appears twice, a
-- partial list, a list spanning two rooms) refuses the whole request with
-- SQLSTATE 22023, which the route answers with 400. A list the caller got
-- wrong is not applied in part.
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
  groups INTEGER;
  the_room UUID;
  total INTEGER;
  changed INTEGER;
BEGIN
  IF p_family_id IS NULL OR p_list IS NULL OR p_list NOT IN ('devices', 'favourites') THEN
    RAISE EXCEPTION 'catalogue_reorder: unknown list %', p_list USING ERRCODE = '22023';
  END IF;
  IF wanted = 0 OR array_position(p_ids, NULL) IS NOT NULL
     OR (SELECT count(DISTINCT x) FROM unnest(p_ids) x) <> wanted THEN
    RAISE EXCEPTION 'catalogue_reorder: ids must be distinct and non-empty' USING ERRCODE = '22023';
  END IF;

  -- Lock the family's rows, in id order, before reading anything: a
  -- concurrent favourite toggle or room move waits instead of changing the
  -- list between these checks and the UPDATE, and two overlapping reorders
  -- take their locks in the same order rather than deadlocking.
  PERFORM 1 FROM public.catalogue_items c
   WHERE c.family_id = p_family_id
   ORDER BY c.id FOR UPDATE;

  SELECT count(*) INTO matched FROM public.catalogue_items c
   WHERE c.family_id = p_family_id
     AND c.id = ANY (p_ids)
     AND (p_list = 'devices' OR c.favourite);
  IF matched <> wanted THEN
    RAISE EXCEPTION 'catalogue_reorder: % of % ids are not in the family''s % list', wanted - matched, wanted, p_list
      USING ERRCODE = '22023';
  END IF;

  IF p_list = 'favourites' THEN
    SELECT count(*) INTO total FROM public.catalogue_items c
     WHERE c.family_id = p_family_id AND c.favourite;
    IF total <> wanted THEN
      RAISE EXCEPTION 'catalogue_reorder: % favourites named, the family has %', wanted, total
        USING ERRCODE = '22023';
    END IF;

    UPDATE public.catalogue_items c
       SET favourite_position = o.ord - 1
      FROM unnest(p_ids) WITH ORDINALITY AS o(id, ord)
     WHERE c.id = o.id AND c.family_id = p_family_id AND c.favourite;
  ELSE
    SELECT count(DISTINCT c.room_id) + max(CASE WHEN c.room_id IS NULL THEN 1 ELSE 0 END), min(c.room_id::text)::uuid
      INTO groups, the_room
      FROM public.catalogue_items c
     WHERE c.family_id = p_family_id AND c.id = ANY (p_ids);
    IF groups <> 1 THEN
      RAISE EXCEPTION 'catalogue_reorder: the devices named are in % rooms', groups USING ERRCODE = '22023';
    END IF;
    SELECT count(*) INTO total FROM public.catalogue_items c
     WHERE c.family_id = p_family_id AND c.room_id IS NOT DISTINCT FROM the_room;
    IF total <> wanted THEN
      RAISE EXCEPTION 'catalogue_reorder: % devices named, the room has %', wanted, total
        USING ERRCODE = '22023';
    END IF;

    UPDATE public.catalogue_items c
       SET position = o.ord - 1
      FROM unnest(p_ids) WITH ORDINALITY AS o(id, ord)
     WHERE c.id = o.id AND c.family_id = p_family_id;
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
