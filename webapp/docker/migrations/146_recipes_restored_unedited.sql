-- A restored recipe is nobody's edit.
--
-- 143_recipe_edits_keep_both.sql closes a recipe that the server changed to
-- pages of the previous version for a day. The ingredients that follow a new
-- recipe's row are told from such a change by the recipe's age, under a
-- minute. A restored recipe keeps the day it was first written, so every one
-- with ingredients or tags counted as changed by the server, and after going
-- back to an older image it could not be edited there for a day.
--
-- The restore (src/lib/backup/restore-db.ts) has kinboard.restore = 'on' for
-- its transaction, as 140_todo_schedule_restore.sql describes. With it on,
-- ingredients and tags leave no mark of a change.
--
-- Only this function is replaced, and nothing else in it differs from 143.
-- Additive and idempotent.

CREATE OR REPLACE FUNCTION public.recipes_track_content()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  -- A statement that sets content_rev is recipe_parts_track_content below:
  -- the ingredients or tags changed, not the row.
  parts BOOLEAN;
  own BOOLEAN;
  browser BOOLEAN := current_user = 'authenticated';
  -- A browser writing the tables itself: a page of the previous version.
  direct BOOLEAN := current_user = 'authenticated'
                    AND coalesce(current_setting('tiedenwerk.recipe_save', true), '') <> 'on';
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.content_rev := gen_random_uuid();
    NEW.content_changed_at := NULL;
    NEW.content_changed_by := NULL;
    RETURN NEW;
  END IF;

  parts := NEW.content_rev IS DISTINCT FROM OLD.content_rev;
  own := (NEW.title, NEW.description, NEW.servings, NEW.prep_time_minutes, NEW.cook_time_minutes,
          NEW.total_time_minutes, NEW.difficulty, NEW.instructions, NEW.image_url)
         IS DISTINCT FROM
         (OLD.title, OLD.description, OLD.servings, OLD.prep_time_minutes, OLD.cook_time_minutes,
          OLD.total_time_minutes, OLD.difficulty, OLD.instructions, OLD.image_url);
  NEW.content_rev := OLD.content_rev;
  NEW.content_changed_at := OLD.content_changed_at;
  NEW.content_changed_by := OLD.content_changed_by;
  IF NOT parts AND NOT own THEN
    RETURN NEW;
  END IF;

  IF direct
     AND OLD.content_changed_at > now() - INTERVAL '1 day'
     AND OLD.content_changed_by IS DISTINCT FROM public.current_device_id() THEN
    RAISE EXCEPTION 'this recipe was changed on another device in the meantime'
      USING ERRCODE = 'PT409', HINT = 'Reload the page and edit the recipe again.';
  END IF;

  NEW.content_rev := gen_random_uuid();
  -- The ingredients and tags do not count as an edit of the recipe's own row.
  IF parts AND NOT own THEN
    NEW.updated_at := OLD.updated_at;
  END IF;
  -- Not remembered: after a rollback every page writes like this, and each
  -- device's edit would shut the others out of the recipe for a day.
  IF direct THEN
    RETURN NEW;
  END IF;
  -- Not an edit either: the ingredients and tags a restored backup brings.
  IF parts AND coalesce(current_setting('kinboard.restore', true), 'off') = 'on' THEN
    RETURN NEW;
  END IF;
  -- Not an edit: the ingredients and tags that follow a new recipe's row, and
  -- the server keeping a copy of a picture (nothing but image_url differs).
  IF OLD.content_changed_at IS NULL AND OLD.created_at > now() - INTERVAL '1 minute' AND parts THEN
    RETURN NEW;
  END IF;
  IF NOT browser AND NOT parts
     AND (NEW.title, NEW.description, NEW.servings, NEW.prep_time_minutes, NEW.cook_time_minutes,
          NEW.total_time_minutes, NEW.difficulty, NEW.instructions)
         IS NOT DISTINCT FROM
         (OLD.title, OLD.description, OLD.servings, OLD.prep_time_minutes, OLD.cook_time_minutes,
          OLD.total_time_minutes, OLD.difficulty, OLD.instructions) THEN
    RETURN NEW;
  END IF;
  NEW.content_changed_at := now();
  NEW.content_changed_by := CASE WHEN browser THEN public.current_device_id() END;
  RETURN NEW;
END $$;
