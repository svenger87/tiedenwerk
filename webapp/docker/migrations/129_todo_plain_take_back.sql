-- A plain repeating task can be taken back, fully.
--
-- The task page lets a second tap take back a repeating chore ticked today
-- (owner, 2026-12-09: "a second tap takes it back"). 117_todo_plain_tick.sql
-- was written when a plain repeating task -- one that neither takes turns nor
-- tracks -- had no un-tick: a write that moved its last tick back took no
-- award back and kept last_completed_day, and todo_schedule_update logged it
-- as a second "completed". So a taken-back chore kept its points (and a tick
-- later that day paid nobody, today being already paid), the creature still
-- counted it done today, the task log showed it done twice, and a later
-- take-back could restore a tick that had itself been taken back.
--
-- Now a write that sends a plain repeating task's last tick as nothing, or as
-- a time before the family's today, while the stored tick is from today, is
-- a take-back, and the database decides what it goes back to, whatever time
-- the screen sent:
--
--   last_completed, last_completed_day
--                    the newest tick in the task log before today that no
--                    later take-back of its day cancelled
--                    (todo_plain_last_tick); without one in the log (purged,
--                    or never done), the time the screen sent if it is
--                    before today, else nothing
--   last_completed_by
--                    whoever that tick recorded (its done_by), while still
--                    in the family
--   points           today's award goes. A tick again later today is paid by
--                    117's rule against the pay before, so exactly once, to
--                    whoever did it then
--   task log         "uncompleted" for the day taken back, not "completed"
--
-- A time within today that is not later than today's stored tick is a second
-- tick, not a take-back -- two screens racing, or a screen whose clock runs
-- behind a fast panel's -- and changes nothing: no undo, no award taken or
-- paid, no log line. A take-back when the stored tick is not from today (a
-- second screen that had not seen the first one's take-back) has nothing to
-- take back and changes nothing either, even when the time it sent is later
-- than the tick restored, as for a task that takes turns
-- (before, 117 kept the day but let the time and who did it be cleared).
--
-- A tick stamped before today while the stored tick is not from today is
-- one of those stale take-backs too, and changes nothing (before, 117 took
-- any later time for a tick on today).
--
-- Unchanged: ticks that move forward within today; tasks that take turns or
-- track, and one-offs.
--
-- Additive: functions and triggers only. Idempotent: safe to re-run.

-- The newest tick of a plain repeating task before `p_before`, from the task
-- log, skipping any whose day a later "uncompleted" took back.
CREATE OR REPLACE FUNCTION public.todo_plain_last_tick(p_todo UUID, p_before DATE)
RETURNS TABLE (tick_at TIMESTAMPTZ, tick_day DATE, tick_by UUID)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT e.at, e.day,
         CASE WHEN (e.detail ->> 'done_by') ~ '^[0-9a-fA-F-]{36}$' THEN (e.detail ->> 'done_by')::UUID END
    FROM public.todo_events e
   WHERE e.todo_id = p_todo AND e.kind = 'completed' AND e.day IS NOT NULL AND e.day < p_before
     AND NOT EXISTS (
       SELECT 1 FROM public.todo_events u
        WHERE u.todo_id = p_todo AND u.kind = 'uncompleted' AND u.day = e.day AND u.at > e.at
     )
   ORDER BY e.at DESC
   LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.todo_plain_last_tick(UUID, DATE) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.todo_plain_last_tick(UUID, DATE) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.todo_plain_last_tick(UUID, DATE) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.todo_plain_last_tick(UUID, DATE) TO service_role;
  END IF;
END $$;

-- Replaces 117's function. Unchanged except the take-back branch.
CREATE OR REPLACE FUNCTION public.todo_plain_tick()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  today DATE;
  zone TEXT;
  prev RECORD;
  plain BOOLEAN;
  sent_day DATE;
BEGIN
  IF coalesce(current_setting('kinboard.todo_system', true), 'off') = 'on' THEN
    RETURN NEW;
  END IF;
  IF coalesce(NEW.recurrence, 'once') = 'once' AND coalesce(OLD.recurrence, 'once') = 'once' THEN
    RETURN NEW;
  END IF;

  IF NEW.last_completed IS DISTINCT FROM OLD.last_completed
     AND (NEW.recurrence IS DISTINCT FROM OLD.recurrence
          OR NEW.rotation_person_ids IS DISTINCT FROM OLD.rotation_person_ids
          OR NEW.track_completion IS DISTINCT FROM OLD.track_completion
          OR NEW.due_date IS DISTINCT FROM OLD.due_date
          OR NEW.created_at IS DISTINCT FROM OLD.created_at) THEN
    RAISE EXCEPTION 'a tick cannot change how the task repeats in the same write'
      USING ERRCODE = 'P0001', HINT = 'tick_with_edit';
  END IF;

  today := public.family_today(NEW.family_id);
  plain := coalesce(NEW.recurrence, 'once') <> 'once'
    AND NOT public.todo_keeps_schedule(NEW.recurrence, NEW.rotation_person_ids, NEW.track_completion);
  IF plain AND NEW.last_completed IS NOT NULL THEN
    zone := public.family_time_zone(NEW.family_id);
    sent_day := (NEW.last_completed AT TIME ZONE zone)::DATE;
  END IF;

  IF plain AND NEW.last_completed IS DISTINCT FROM OLD.last_completed
     AND OLD.last_completed_day IS DISTINCT FROM today
     AND (NEW.last_completed IS NULL OR sent_day < today) THEN
    -- A take-back (nothing, or a time before today) with no tick of today to
    -- take back -- a second screen that had not seen the first one's
    -- take-back yet -- whatever time it sent, even one later than the tick
    -- the first take-back restored: it keeps what it has, as a task that
    -- takes turns does.
    NEW.last_completed := OLD.last_completed;
    NEW.last_completed_day := OLD.last_completed_day;
  ELSIF NEW.last_completed IS NOT NULL
     AND (OLD.last_completed IS NULL OR NEW.last_completed > OLD.last_completed) THEN
    -- A tick: for the family's today.
    NEW.last_completed_day := today;
  ELSIF plain AND NEW.last_completed IS DISTINCT FROM OLD.last_completed
     AND NEW.last_completed IS NOT NULL AND sent_day >= today THEN
    IF OLD.last_completed_day = today THEN
      -- A time within today that is not later than today's tick: a second
      -- tick -- two screens racing, or one whose clock runs behind a fast
      -- panel's. It is done already; nothing changes.
      NEW.last_completed := OLD.last_completed;
      NEW.last_completed_day := OLD.last_completed_day;
    ELSE
      -- A tick today, stamped before an earlier day's tick that a panel
      -- with a fast clock stamped with today's time (yesterday at 23:59,
      -- stamped 00:03; this one at 00:02). It is a tick: just after that
      -- stamp, so it reads as one everywhere.
      NEW.last_completed := OLD.last_completed + INTERVAL '1 millisecond';
      NEW.last_completed_day := today;
    END IF;
  ELSIF plain AND NEW.last_completed IS DISTINCT FROM OLD.last_completed THEN
    -- A take-back of today's tick: back to the tick before it.
    SELECT * INTO prev FROM public.todo_plain_last_tick(NEW.id, today);
    IF FOUND THEN
      NEW.last_completed := prev.tick_at;
      NEW.last_completed_day := prev.tick_day;
    ELSIF NEW.last_completed IS NOT NULL THEN
      -- No tick before it in the log: the time the screen sent, before today.
      NEW.last_completed_day := sent_day;
    ELSE
      NEW.last_completed_day := NULL;
    END IF;
  ELSE
    -- Anything else keeps the day it had (a scheduled task's un-tick is
    -- given its day by todos_schedule_update).
    NEW.last_completed_day := OLD.last_completed_day;
  END IF;
  RETURN NEW;
END $$;

-- Replaces 066's function. Unchanged except how a task without a schedule
-- logs: a tick only when it moves forward, and a take-back as "uncompleted".
CREATE OR REPLACE FUNCTION public.todo_schedule_update()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  today DATE;
  was_scheduled BOOLEAN;
  is_scheduled BOOLEAN;
  rotates BOOLEAN;
  changed TEXT[] := '{}';
  schedule_changed BOOLEAN;
  open_day DATE;
  from_day DATE;
  phase DATE;
  ticking BOOLEAN;
  unticking BOOLEAN;
  occ RECORD;
  turn UUID;
  prev RECORD;
BEGIN
  IF coalesce(current_setting('kinboard.todo_system', true), 'off') = 'on' THEN
    RETURN NEW;
  END IF;
  -- The family is being deleted, and everything of it with it: there is no
  -- history left to keep.
  IF NOT EXISTS (SELECT 1 FROM public.families WHERE id = NEW.family_id) THEN
    RETURN NEW;
  END IF;

  -- The columns only this trigger writes.
  NEW.schedule_start_day := OLD.schedule_start_day;
  NEW.schedule_anchor_day := OLD.schedule_anchor_day;
  NEW.rotation_offset := OLD.rotation_offset;
  NEW.carry_day := OLD.carry_day;
  NEW.tracking_started_day := OLD.tracking_started_day;
  -- Only a repeating task can take turns.
  NEW.rotation_person_ids := CASE WHEN public.todo_keeps_schedule(NEW.recurrence, '{}', true)
    THEN public.todo_clean_rotation(NEW.family_id, NEW.rotation_person_ids) END;

  was_scheduled := OLD.schedule_start_day IS NOT NULL
    AND public.todo_keeps_schedule(OLD.recurrence, OLD.rotation_person_ids, OLD.track_completion);
  is_scheduled := public.todo_keeps_schedule(NEW.recurrence, NEW.rotation_person_ids, NEW.track_completion);
  rotates := NEW.rotation_person_ids IS NOT NULL;

  ticking := NEW.last_completed IS NOT NULL AND NEW.last_completed IS DISTINCT FROM OLD.last_completed;
  unticking := NEW.last_completed IS NULL AND OLD.last_completed IS NOT NULL;

  -- Today is the family's, whatever day the caller sent with a tick: a tick
  -- or an un-tick lands on the family's open day and nowhere else. A screen
  -- whose clock is a day behind sent yesterday's date, and was believed, so
  -- yesterday's missed turn could be turned in -- and with tomorrow's, the
  -- next turn ticked early.
  today := public.family_today(NEW.family_id);

  -- What changed, for the log and to know whether the schedule did.
  IF NEW.title IS DISTINCT FROM OLD.title THEN changed := array_append(changed, 'title'); END IF;
  IF NEW.person_id IS DISTINCT FROM OLD.person_id AND NOT rotates THEN changed := array_append(changed, 'person'); END IF;
  IF NEW.due_date IS DISTINCT FROM OLD.due_date THEN changed := array_append(changed, 'due_date'); END IF;
  IF NEW.priority IS DISTINCT FROM OLD.priority THEN changed := array_append(changed, 'priority'); END IF;
  IF NEW.recurrence IS DISTINCT FROM OLD.recurrence THEN changed := array_append(changed, 'recurrence'); END IF;
  IF NEW.icon IS DISTINCT FROM OLD.icon THEN changed := array_append(changed, 'icon'); END IF;
  IF NEW.points IS DISTINCT FROM OLD.points THEN changed := array_append(changed, 'points'); END IF;
  IF NEW.rotation_person_ids IS DISTINCT FROM OLD.rotation_person_ids THEN changed := array_append(changed, 'rotation'); END IF;
  IF NEW.track_completion IS DISTINCT FROM OLD.track_completion THEN changed := array_append(changed, 'tracking'); END IF;
  schedule_changed := changed && ARRAY['person', 'due_date', 'recurrence', 'rotation'];

  -- Deleted: write its days down first, so the bin does not swallow them.
  -- Restored: the days spent in the bin are not missed -- nobody could tick
  -- the task there -- so tracking resumes today.
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    IF was_scheduled THEN PERFORM public.todo_close_days(OLD, today); END IF;
    PERFORM public.todo_log(NEW, 'deleted');
    RETURN NEW;
  END IF;
  IF NEW.deleted_at IS NULL AND OLD.deleted_at IS NOT NULL THEN
    IF NEW.track_completion THEN NEW.tracking_started_day := greatest(OLD.tracking_started_day, today); END IF;
    PERFORM public.todo_log(NEW, 'restored');
  END IF;

  -- Tracking switched on: history starts today, without back-filling.
  IF NEW.track_completion AND NOT OLD.track_completion THEN
    NEW.tracking_started_day := today;
  END IF;

  IF NOT is_scheduled THEN
    IF was_scheduled THEN PERFORM public.todo_close_days(OLD, today); END IF;
    NEW.schedule_start_day := NULL;
    NEW.schedule_anchor_day := NULL;
    NEW.rotation_offset := 0;
    NEW.carry_day := NULL;
  ELSIF NOT was_scheduled THEN
    -- Starting to keep a schedule: as a new task would.
    NEW.carry_day := NULL;
    NEW.rotation_offset := 0;
    NEW.schedule_anchor_day := coalesce(NEW.due_date, today);
    NEW.schedule_start_day := public.todo_first_due_day(
      NEW.recurrence, NEW.schedule_anchor_day, greatest(NEW.schedule_anchor_day, today));
  ELSIF schedule_changed THEN
    -- Applies from the next due day. The days already over are written
    -- down under the schedule they had; the day still open keeps its person
    -- and stays open until the new schedule's first day.
    PERFORM public.todo_close_days(OLD, today);
    open_day := public.todo_current_day(OLD, today);
    turn := NULL;
    IF open_day IS NOT NULL THEN
      turn := public.todo_turn_person(OLD, open_day);
      INSERT INTO public.todo_occurrences (family_id, todo_id, day, person_id, status)
      VALUES (NEW.family_id, NEW.id, open_day, turn, 'open')
      ON CONFLICT (todo_id, day) DO NOTHING;
      from_day := today + 1;
    ELSE
      from_day := today;
    END IF;
    NEW.carry_day := open_day;
    -- Keep the weekday a weekly task falls on, and the date a monthly one
    -- does, unless a new start was picked.
    phase := coalesce(NEW.due_date, OLD.schedule_anchor_day, OLD.schedule_start_day, from_day);
    NEW.schedule_anchor_day := phase;
    NEW.schedule_start_day := public.todo_first_due_day(
      NEW.recurrence, phase, greatest(from_day, coalesce(NEW.due_date, from_day)));
    -- The turns carry on after the open day's person, in the new order.
    NEW.rotation_offset := CASE WHEN rotates
      THEN public.todo_next_turn_index(OLD.rotation_person_ids, NEW.rotation_person_ids, turn) ELSE 0 END;
    turn := NULL;
  END IF;

  IF array_length(changed, 1) > 0 AND (OLD.deleted_at IS NULL) THEN
    PERFORM public.todo_log(NEW, 'edited', NULL, NULL, jsonb_build_object('fields', to_jsonb(changed)));
  END IF;

  IF is_scheduled THEN
    open_day := public.todo_current_day(NEW, today);

    IF ticking THEN
      IF open_day IS NULL THEN
        RAISE EXCEPTION 'no turn of this task is open yet' USING ERRCODE = 'P0001', HINT = 'no_open_turn';
      END IF;
      turn := public.todo_turn_person(NEW, open_day);
      SELECT * INTO occ FROM public.todo_occurrences WHERE todo_id = NEW.id AND day = open_day;
      IF FOUND AND occ.status = 'done' THEN
        -- Already done: a second tick changes nothing.
        NEW.last_completed := OLD.last_completed;
        NEW.last_completed_day := OLD.last_completed_day;
      ELSE
        INSERT INTO public.todo_occurrences (family_id, todo_id, day, person_id, status, completed_at)
        VALUES (NEW.family_id, NEW.id, open_day, turn, 'done', NEW.last_completed)
        ON CONFLICT (todo_id, day) DO UPDATE SET status = 'done', completed_at = EXCLUDED.completed_at;
        NEW.last_completed_day := open_day;
        PERFORM public.todo_log(NEW, 'completed', turn, open_day);
      END IF;
    ELSIF unticking THEN
      SELECT * INTO occ FROM public.todo_occurrences WHERE todo_id = NEW.id AND day = open_day;
      IF open_day IS NOT NULL AND FOUND AND occ.status = 'done' THEN
        UPDATE public.todo_occurrences SET status = 'open', completed_at = NULL WHERE id = occ.id;
        SELECT completed_at, day INTO prev FROM public.todo_occurrences
          WHERE todo_id = NEW.id AND status = 'done' AND day < open_day
          ORDER BY day DESC LIMIT 1;
        NEW.last_completed := prev.completed_at;
        NEW.last_completed_day := prev.day;
        PERFORM public.todo_log(NEW, 'uncompleted', occ.person_id, open_day);
      ELSE
        -- Nothing open is done: nothing to take back.
        NEW.last_completed := OLD.last_completed;
        NEW.last_completed_day := OLD.last_completed_day;
      END IF;
    END IF;

    IF rotates THEN
      NEW.person_id := public.todo_turn_person(NEW, coalesce(open_day, NEW.schedule_start_day));
    END IF;
  ELSE
    -- A task without a schedule logs its ticks as it always made them: a
    -- tick moves its last tick forward. A take-back (todo_plain_tick moved
    -- the day off today) is logged as one, for the day taken back; it used
    -- to log a second "completed". Any other move back logs nothing.
    IF NEW.recurrence IS NOT NULL AND NEW.recurrence <> 'once' THEN
      IF ticking AND (OLD.last_completed IS NULL OR NEW.last_completed > OLD.last_completed) THEN
        PERFORM public.todo_log(NEW, 'completed', NEW.person_id, NEW.last_completed_day);
      ELSIF OLD.last_completed_day = today AND NEW.last_completed_day IS DISTINCT FROM OLD.last_completed_day THEN
        PERFORM public.todo_log(NEW, 'uncompleted', NEW.person_id, OLD.last_completed_day);
      END IF;
    END IF;
  END IF;

  IF coalesce(NEW.recurrence, 'once') = 'once' THEN
    IF NEW.completed AND NOT coalesce(OLD.completed, false) THEN
      PERFORM public.todo_log(NEW, 'completed', NEW.person_id, NULL);
    ELSIF NOT NEW.completed AND coalesce(OLD.completed, false) THEN
      PERFORM public.todo_log(NEW, 'uncompleted', NEW.person_id, NULL);
    END IF;
  END IF;

  RETURN NEW;
END $$;

-- Replaces 083's function. Unchanged except the take-back of a plain
-- repeating task: back to whoever did the tick it went back to.
CREATE OR REPLACE FUNCTION public.todo_record_done_by()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  doer UUID;
  ticked BOOLEAN;
  unticked BOOLEAN;
BEGIN
  -- Only this family's people, and not one in the recycle bin.
  IF NEW.done_by IS NOT NULL THEN
    SELECT p.id INTO doer FROM public.people p
     WHERE p.id = NEW.done_by AND p.family_id = NEW.family_id AND p.deleted_at IS NULL;
  END IF;
  NEW.done_by := NULL;

  IF coalesce(current_setting('kinboard.todo_system', true), 'off') = 'on' THEN
    NEW.last_completed_by := OLD.last_completed_by;
    RETURN NEW;
  END IF;

  IF coalesce(NEW.recurrence, 'once') = 'once' THEN
    ticked := NEW.completed AND NOT coalesce(OLD.completed, false);
    unticked := NOT NEW.completed AND coalesce(OLD.completed, false);
  ELSE
    -- What todos_schedule_update left: a tick moves last_completed forward;
    -- an un-tick moves it back to the previous done day, or to nothing.
    ticked := NEW.last_completed IS NOT NULL
      AND (OLD.last_completed IS NULL OR NEW.last_completed > OLD.last_completed);
    unticked := NOT ticked AND NEW.last_completed IS DISTINCT FROM OLD.last_completed;
  END IF;

  IF ticked THEN
    NEW.last_completed_by := doer;
    IF NEW.last_completed_day IS NOT NULL THEN
      UPDATE public.todo_occurrences SET completed_by = doer
       WHERE todo_id = NEW.id AND day = NEW.last_completed_day AND status = 'done';
    END IF;
    IF doer IS NOT NULL THEN
      -- The log line todo_log just wrote for this tick, in this transaction.
      UPDATE public.todo_events SET detail = detail || jsonb_build_object('done_by', doer)
       WHERE id = (
         SELECT e.id FROM public.todo_events e
          WHERE e.todo_id = NEW.id AND e.kind = 'completed' AND e.at >= now()
          ORDER BY e.at DESC LIMIT 1
       );
    END IF;
  ELSIF unticked THEN
    UPDATE public.todo_occurrences SET completed_by = NULL
     WHERE todo_id = NEW.id AND status <> 'done' AND completed_by IS NOT NULL
       AND day = OLD.last_completed_day;
    -- Back to whoever did the day that is now the latest one done.
    NEW.last_completed_by := (
      SELECT o.completed_by FROM public.todo_occurrences o
       WHERE o.todo_id = NEW.id AND o.day = NEW.last_completed_day AND o.status = 'done'
    );
    -- A plain repeating task taken back (todo_plain_tick moved its day
    -- back): whoever did the tick it went back to, from the task log, while
    -- they are still in the family.
    IF NEW.schedule_start_day IS NULL AND NEW.carry_day IS NULL
       AND NEW.last_completed_day IS DISTINCT FROM OLD.last_completed_day THEN
      NEW.last_completed_by := (
        SELECT p.id FROM public.todo_plain_last_tick(NEW.id, OLD.last_completed_day) t
          JOIN public.people p ON p.id = t.tick_by
         WHERE t.tick_day = NEW.last_completed_day AND p.family_id = NEW.family_id AND p.deleted_at IS NULL
      );
    END IF;
  ELSE
    -- Set here and nowhere else: an edit does not say who did anything.
    NEW.last_completed_by := OLD.last_completed_by;
  END IF;
  RETURN NEW;
END $$;

-- Replaces 117's function. Unchanged except the plain repeating branch: it
-- pays only a tick that moves the day forward, and a take-back of today's
-- tick takes today's award back.
CREATE OR REPLACE FUNCTION public.record_todo_points() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  award_key TEXT;
  award_person UUID := coalesce(NEW.last_completed_by, NEW.person_id);
  occ RECORD;
  today DATE;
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
    -- A tick (todo_plain_tick moved the day to today): paid once a full
    -- period has passed since the last paid tick.
    today := public.family_today(NEW.family_id);
    IF public.todo_plain_pays(NEW.recurrence, public.todo_last_award_day(NEW.id),
                              public.todo_week_awards(NEW.id, today), today) THEN
      award_key := today::TEXT;
    END IF;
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

  INSERT INTO public.todo_point_awards (family_id, person_id, todo_id, completion_key, points)
  VALUES (NEW.family_id, award_person, NEW.id, award_key, NEW.points)
  ON CONFLICT (todo_id, completion_key) DO NOTHING;
  RETURN NEW;
END $$;
