-- A note keeps its updated_at on its way into the recycle bin and back.
--
-- Home and the screensaver show one pinned note: the one updated most
-- recently (pinnedWallNote, lib/note.ts). update_notes_updated_at stamped
-- every UPDATE with now(), and the soft delete (056) and a restore from the
-- bin are UPDATEs of deleted_at. So undoing the delete of a pinned note that
-- was NOT on the wall made it the newest pinned note, and it silently took
-- the wall's place on every screen. Owner's rule for the notes redesign:
-- the wall never changes without saying so.
--
-- Now an UPDATE that changes deleted_at and nothing else leaves updated_at
-- as it was; every other UPDATE is stamped as before. A restored note comes
-- back exactly as it was deleted, and the wall is what it was before the
-- delete. Only notes: for the other tables an undo that freshens updated_at
-- changes nothing anyone sees.
--
-- Idempotent: CREATE OR REPLACE, and the trigger dropped and made again.

CREATE OR REPLACE FUNCTION public.notes_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.deleted_at IS DISTINCT FROM OLD.deleted_at
     AND (to_jsonb(NEW) - 'deleted_at' - 'updated_at') = (to_jsonb(OLD) - 'deleted_at' - 'updated_at') THEN
    NEW.updated_at = OLD.updated_at;
  ELSE
    NEW.updated_at = now();
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS update_notes_updated_at ON public.notes;
CREATE TRIGGER update_notes_updated_at
  BEFORE UPDATE ON public.notes
  FOR EACH ROW EXECUTE FUNCTION public.notes_touch_updated_at();
