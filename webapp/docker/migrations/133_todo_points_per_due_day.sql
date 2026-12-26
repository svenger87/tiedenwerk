-- A plain repeating task pays for each time it comes due, also after a late tick.
--
-- 117_todo_plain_tick.sql paid a tick by the day of the last PAID tick alone.
-- Two kinds of task lost a payment that way although the list showed them due:
--
--   picked weekdays  a Sunday chore done on Monday counted as that new
--                    Monday-to-Sunday week's one pay, so doing it on time the
--                    next Sunday paid nothing
--   monthly          a task for the 1st done on the 5th paid nothing on the
--                    next 1st, which was not yet a month after the 5th
--
-- An award now remembers the due day it is for (todo_point_awards.due_day),
-- and the next tick is judged against that:
--
--   picked weekdays  the week an award counts in is its due day's, so the late
--                    Monday tick uses up last Sunday, not the coming one
--   monthly          a date of the task that came round after the last paid
--                    tick, at least a month after the due day that tick was
--                    for, pays
--
-- Still never two for one due day, also when the schedule is moved about: a
-- picked-weekday task pays for at most as many due days of a week as it has
-- days, and the due days a monthly one is paid for lie a month or more apart,
-- whatever its date or its creation day is edited to. Daily, weekly and fortnightly tasks,
-- one-offs, and tasks that take turns or track are unchanged. An award
-- without a due day (a task that takes turns: its key is the due day; an
-- award from before) counts by its key.
--
-- Additive: one nullable column, functions. Idempotent: safe to re-run.

ALTER TABLE public.todo_point_awards ADD COLUMN IF NOT EXISTS due_day DATE;

-- The latest day up to `p_today` on which a task falls due by its dates:
-- picked weekdays, or monthly on `p_anchor`'s day of the month
-- (lib/todo-recurrence.ts, monthlyAnchorKey). NULL for every other
-- repetition, which counts from the last tick, and before the first one.
CREATE OR REPLACE FUNCTION public.todo_plain_due_day(p_recurrence TEXT, p_anchor DATE, p_today DATE)
RETURNS DATE LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN p_recurrence = 'monthly' THEN public.todo_prev_due_day('monthly', p_anchor, p_today, p_anchor)
    WHEN p_recurrence LIKE 'days:%' THEN (
      SELECT max(d)::DATE FROM generate_series(p_today - 6, p_today, INTERVAL '1 day') AS d
       WHERE extract(dow FROM d)::INTEGER = ANY (public.todo_weekdays(p_recurrence)))
  END;
$$;

-- The due day a tick on `p_today` is paid for, or NULL when it pays nothing.
-- `p_due`: todo_plain_due_day's answer. `p_last_paid`, `p_last_due`: the
-- newest award's key and the due day it was for. `p_week_paid`: awards for
-- due days in p_due's Monday-to-Sunday week. Pure.
CREATE OR REPLACE FUNCTION public.todo_plain_settles(
  p_recurrence TEXT, p_due DATE, p_last_paid DATE, p_last_due DATE, p_week_paid INTEGER, p_today DATE
) RETURNS DATE LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF p_recurrence = 'monthly' AND p_last_paid IS NOT NULL THEN
    IF p_due > p_last_paid AND p_due >= public.todo_month_day(coalesce(p_last_due, p_last_paid), 1) THEN
      RETURN p_due;
    END IF;
    -- A month since the last pay without such a date (the task's date was
    -- moved, or this is an early tick): paid as before, and counted from today.
    RETURN CASE WHEN public.todo_plain_pays(p_recurrence, p_last_paid, p_week_paid, p_today) THEN p_today END;
  END IF;
  RETURN CASE WHEN public.todo_plain_pays(p_recurrence, p_last_paid, p_week_paid, p_today)
    THEN coalesce(p_due, p_today) END;
END $$;

-- The due day a task's newest award was for.
CREATE OR REPLACE FUNCTION public.todo_last_award_due(p_todo UUID)
RETURNS DATE LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(due_day, completion_key::DATE) FROM public.todo_point_awards
   WHERE todo_id = p_todo AND kind = 'task' AND completion_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
   ORDER BY completion_key DESC LIMIT 1;
$$;

-- Replaces 117's: how many awards were for a due day in `p_day`'s
-- Monday-to-Sunday week. It counted the days the ticks were made on.
CREATE OR REPLACE FUNCTION public.todo_week_awards(p_todo UUID, p_day DATE)
RETURNS INTEGER LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT count(*)::INTEGER FROM public.todo_point_awards
   WHERE todo_id = p_todo AND kind = 'task' AND completion_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     AND date_trunc('week', coalesce(due_day, completion_key::DATE)) = date_trunc('week', p_day);
$$;

-- Server-side only, as 117's helpers are.
REVOKE ALL ON FUNCTION public.todo_plain_due_day(TEXT, DATE, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.todo_plain_settles(TEXT, DATE, DATE, DATE, INTEGER, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.todo_last_award_due(UUID) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.todo_plain_due_day(TEXT, DATE, DATE) FROM anon;
    REVOKE ALL ON FUNCTION public.todo_plain_settles(TEXT, DATE, DATE, DATE, INTEGER, DATE) FROM anon;
    REVOKE ALL ON FUNCTION public.todo_last_award_due(UUID) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.todo_plain_due_day(TEXT, DATE, DATE) FROM authenticated;
    REVOKE ALL ON FUNCTION public.todo_plain_settles(TEXT, DATE, DATE, DATE, INTEGER, DATE) FROM authenticated;
    REVOKE ALL ON FUNCTION public.todo_last_award_due(UUID) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.todo_plain_due_day(TEXT, DATE, DATE) TO service_role;
    GRANT EXECUTE ON FUNCTION public.todo_plain_settles(TEXT, DATE, DATE, DATE, INTEGER, DATE) TO service_role;
    GRANT EXECUTE ON FUNCTION public.todo_last_award_due(UUID) TO service_role;
  END IF;
END $$;

-- Awards made before this: the due day they were for, by the task's dates as
-- they are now.
UPDATE public.todo_point_awards a
   SET due_day = d.due
  FROM (
    SELECT w.id, public.todo_plain_due_day(t.recurrence,
             coalesce(t.due_date, (t.created_at AT TIME ZONE public.family_time_zone(t.family_id))::DATE),
             w.completion_key::DATE) AS due
      FROM public.todo_point_awards w
      JOIN public.todos t ON t.id = w.todo_id
     WHERE w.due_day IS NULL AND w.kind = 'task'
       AND w.completion_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       AND (t.recurrence = 'monthly' OR t.recurrence LIKE 'days:%')
       AND t.schedule_start_day IS NULL AND t.carry_day IS NULL
  ) d
 WHERE d.id = a.id AND d.due IS NOT NULL;

-- Replaces 129's function. Unchanged except the plain repeating branch: which
-- due day a tick is paid for is todo_plain_settles', and the award keeps it.
CREATE OR REPLACE FUNCTION public.record_todo_points() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  award_key TEXT;
  award_person UUID := coalesce(NEW.last_completed_by, NEW.person_id);
  occ RECORD;
  today DATE;
  award_due DATE;
BEGIN
  -- Reopening a one-off task reverses that task's award.
  IF OLD.completed AND NOT NEW.completed AND COALESCE(OLD.recurrence, 'once') = 'once' THEN
    DELETE FROM public.todo_point_awards WHERE todo_id = NEW.id AND completion_key = 'once';
  END IF;

  IF NEW.schedule_start_day IS NOT NULL OR NEW.carry_day IS NOT NULL THEN
    -- Un-ticked: the day it was done on is no longer done.
    IF OLD.last_completed_day IS NOT NULL
       AND NEW.last_completed_day IS DISTINCT FROM OLD.last_completed_day
       AND NOT EXISTS (
         SELECT 1 FROM public.todo_occurrences
          WHERE todo_id = NEW.id AND day = OLD.last_completed_day AND status = 'done'
       ) THEN
      DELETE FROM public.todo_point_awards
       WHERE todo_id = NEW.id AND completion_key = OLD.last_completed_day::TEXT;
    END IF;
    -- Ticked: the day moves forward, never back (an un-tick moves it back).
    IF NEW.last_completed_day IS NOT NULL
       AND (OLD.last_completed_day IS NULL OR NEW.last_completed_day > OLD.last_completed_day) THEN
      SELECT person_id, completed_by, status INTO occ FROM public.todo_occurrences
       WHERE todo_id = NEW.id AND day = NEW.last_completed_day;
      IF FOUND AND occ.status = 'done' THEN
        award_key := NEW.last_completed_day::TEXT;
        award_person := coalesce(occ.completed_by, occ.person_id);
      END IF;
    END IF;
  ELSIF COALESCE(NEW.recurrence, 'once') = 'once' THEN
    IF NEW.completed AND NOT OLD.completed THEN award_key := 'once'; END IF;
  ELSIF NEW.last_completed_day IS NOT NULL
    AND (OLD.last_completed_day IS NULL OR NEW.last_completed_day > OLD.last_completed_day) THEN
    -- A tick (todo_plain_tick moved the day to today): paid when a due day
    -- has come round that no award was for yet.
    today := public.family_today(NEW.family_id);
    award_due := public.todo_plain_due_day(NEW.recurrence,
      coalesce(NEW.due_date, (NEW.created_at AT TIME ZONE public.family_time_zone(NEW.family_id))::DATE), today);
    award_due := public.todo_plain_settles(NEW.recurrence, award_due,
      public.todo_last_award_day(NEW.id), public.todo_last_award_due(NEW.id),
      public.todo_week_awards(NEW.id, coalesce(award_due, today)), today);
    IF award_due IS NOT NULL THEN award_key := today::TEXT; END IF;
  ELSIF OLD.last_completed_day IS NOT NULL
    AND NEW.last_completed_day IS DISTINCT FROM OLD.last_completed_day
    AND OLD.last_completed_day = public.family_today(NEW.family_id)
    AND coalesce(current_setting('kinboard.todo_system', true), 'off') <> 'on' THEN
    -- Taken back (todo_plain_tick moved the day off today; a system write,
    -- which todo_plain_tick leaves alone, is not one): today's tick is
    -- no longer done, and its award goes, as an un-tick of a task that takes
    -- turns does. A tick later today is judged afresh against the pay
    -- before, so it pays once, to whoever did it then.
    DELETE FROM public.todo_point_awards
     WHERE todo_id = NEW.id AND completion_key = OLD.last_completed_day::TEXT;
  END IF;

  -- Never a day still to come.
  IF award_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND award_key::DATE > public.family_today(NEW.family_id) THEN
    award_key := NULL;
  END IF;

  IF award_key IS NULL OR award_person IS NULL OR NEW.points <= 0 OR NOT EXISTS (
    SELECT 1 FROM public.people WHERE id = award_person AND family_id = NEW.family_id AND is_child
  ) THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.todo_point_awards (family_id, person_id, todo_id, completion_key, points, due_day)
  VALUES (NEW.family_id, award_person, NEW.id, award_key, NEW.points, award_due)
  ON CONFLICT (todo_id, completion_key) DO NOTHING;
  RETURN NEW;
END $$;
