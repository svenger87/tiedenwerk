-- An open item that loses its Bring! link is gone from Bring!'s point of
-- view, exactly as if it had been deleted.
--
-- The shopping sheet can rename an item. The sync keys a linked row by its
-- Bring! item, so "Milch" renamed to "Hafermilch" would stay tied to Bring!'s
-- "Milch": Bring! would keep showing "Milch", and ticking "Hafermilch" would
-- tick "Milch" there. So a rename of an open, linked item unlinks it, and the
-- old key has to reach the sync as a removal, the way a delete does
-- (005_bring_pull_sync.sql). The page cannot write bring_removals itself (no
-- grants), so the trigger records it, using the same function as on delete.
--
-- The next sync then does what it does for a deleted item: with two-way sync
-- the old name is ticked off in Bring!, and the renamed row, now unlinked, is
-- put on the list under its new name.
--
-- Additive: a new trigger on an existing function. Nothing else sets
-- bring_item_id to NULL on an existing row (the sync's list-switch handling
-- unlinks in memory only), so no other path starts recording removals.

DROP TRIGGER IF EXISTS trg_shopping_item_bring_unlink ON public.shopping_items;
CREATE TRIGGER trg_shopping_item_bring_unlink
  AFTER UPDATE OF bring_item_id ON public.shopping_items
  FOR EACH ROW
  WHEN (OLD.bring_item_id IS NOT NULL AND NEW.bring_item_id IS NULL AND OLD.checked IS NOT TRUE)
  EXECUTE FUNCTION public.record_bring_removal();
