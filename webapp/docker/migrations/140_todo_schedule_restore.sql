-- A restored task keeps its turns.
--
-- 066_todo_turns.sql starts every new task's schedule afresh: the first
-- person's turn, counted from the due date or today, tracked from today. A
-- family backup restored as a new family inserts its tasks too, and lost what
-- they were in the middle of: whose turn it was, which week an every-two-weeks
-- task falls on, a turn still open after an edit, since when it is tracked.
--
-- The restore (src/lib/backup/restore-db.ts) runs in one transaction and sets
-- kinboard.restore = 'on' for it, as delete_family() sets kinboard.hard_delete.
-- With it on, the columns of a backup that has them are kept. Without them (a
-- backup from before turns existed), and for every other insert, nothing
-- changes. No request through PostgREST can set it.
--
-- Only this function is replaced; the trigger stays as 066 made it. Additive
-- and idempotent. An older image never sets the setting.

CREATE OR REPLACE FUNCTION public.todo_schedule_insert()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  today DATE;
  restoring BOOLEAN := coalesce(current_setting('kinboard.restore', true), 'off') = 'on';
BEGIN
  NEW.rotation_person_ids := CASE WHEN public.todo_keeps_schedule(NEW.recurrence, '{}', true)
    THEN public.todo_clean_rotation(NEW.family_id, NEW.rotation_person_ids) END;
  IF NOT public.todo_keeps_schedule(NEW.recurrence, NEW.rotation_person_ids, NEW.track_completion) THEN
    NEW.carry_day := NULL;
    NEW.rotation_offset := 0;
    NEW.schedule_start_day := NULL;
    NEW.schedule_anchor_day := NULL;
    NEW.tracking_started_day := CASE WHEN NEW.track_completion THEN
      coalesce(CASE WHEN restoring THEN NEW.tracking_started_day END, public.family_today(NEW.family_id)) END;
    RETURN NEW;
  END IF;
  today := public.family_today(NEW.family_id);
  IF restoring AND NEW.schedule_start_day IS NOT NULL THEN
    NEW.schedule_anchor_day := coalesce(NEW.schedule_anchor_day, NEW.schedule_start_day);
    NEW.rotation_offset := greatest(coalesce(NEW.rotation_offset, 0), 0);
    NEW.tracking_started_day := CASE WHEN NEW.track_completion THEN coalesce(NEW.tracking_started_day, today) END;
    -- Whose turn it is comes with the row; a person not in the turns (a file
    -- edited by hand) gives way to the one the schedule names.
    IF NEW.rotation_person_ids IS NOT NULL
       AND (NEW.person_id IS NULL OR NOT NEW.person_id = ANY (NEW.rotation_person_ids)) THEN
      NEW.person_id := public.todo_turn_person(NEW, coalesce(public.todo_current_day(NEW, today), NEW.schedule_start_day));
    END IF;
    RETURN NEW;
  END IF;
  NEW.carry_day := NULL;
  NEW.rotation_offset := 0;
  -- From the start date picked in the form, or today; never in the past,
  -- which would back-fill missed days nobody could have done.
  NEW.schedule_anchor_day := coalesce(NEW.due_date, today);
  NEW.schedule_start_day := public.todo_first_due_day(
    NEW.recurrence, NEW.schedule_anchor_day, greatest(NEW.schedule_anchor_day, today));
  NEW.tracking_started_day := CASE WHEN NEW.track_completion THEN today END;
  IF NEW.rotation_person_ids IS NOT NULL THEN
    NEW.person_id := NEW.rotation_person_ids[1];
  END IF;
  RETURN NEW;
END $$;
