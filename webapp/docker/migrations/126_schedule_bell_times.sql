-- migrations/126_schedule_bell_times.sql
-- Bell times per child, and lessons that follow their bell times and their
-- subject's name.
--
-- Three things went wrong with the timetable once it had been typed in:
--
--   1. The bell times were one list for the whole family (the setting
--      `schedule_periods`). A Grundschule child and a Gymnasium child at
--      schools that ring at different times could not both be right.
--   2. Changing a bell time moved no lesson. Each lesson in
--      `schedules.time_slots` keeps its own copy of `start` and `end`, taken
--      when it was assigned, and every reader (the page, Home, the
--      screensaver, the morning reminders) reads that copy. A school that
--      moved its second lesson by five minutes had to have every lesson
--      assigned again.
--   3. Renaming a subject left its lessons behind. A lesson names its subject
--      by text, so after "Erdkunde" became "Geographie" the lessons still
--      said "Erdkunde", lost their colour and icon, and dropped out of the
--      pack list.
--
-- What this adds:
--
--   people.schedule_periods   a child's own bell times, the same shape as the
--                             setting ([{num, start, end}]). NULL, which
--                             every existing row is, means "the family's
--                             list": nothing changes for a family until
--                             somebody gives a child times of their own.
--                             A column on the child rather than a table: it
--                             is one value per child, goes and comes back
--                             with the child (soft delete, a family's
--                             deletion, backup and restore all carry people
--                             whole), and is covered by people's row-level
--                             security and grants as they are.
--   schedule_slots_retimed    the lessons of one day moved from one list of
--                             bell times to another: only the periods whose
--                             time changed, and only lessons still on the
--                             old time. A lesson whose stored time already
--                             differs from its bell (entered before an
--                             earlier bell edit, or renumbered by the
--                             pre-#246 settings page) is left as it is.
--                             Pure; nothing else.
--   schedule_periods_usable   whether a list has one usable bell time; an
--                             own list without one counts as none.
--   three triggers            which keep the copies in step, in the same
--                             transaction as the write that changed them:
--     people                  a child's own times set, changed or cleared
--                             -> that child's lessons (cleared: the family's
--                             list again);
--     settings                the family's list (`schedule_periods`) written
--                             -> the lessons of every child without times of
--                             their own;
--     subjects                a subject renamed -> the family's lessons that
--                             name it, and the pack-list entry with exactly
--                             its old name (case aside). Not when another
--                             subject of the family still has the old name
--                             (those lessons are that subject's), and not
--                             onto a name another subject already has (that
--                             would merge two subjects).
--
-- Rights. The bell-time triggers run with the writer's (SECURITY INVOKER): a
-- child's times are written by the browser, whose token rewrites its own
-- family's lessons and nothing else under the row-level security it already
-- has; the family's list is written by the server (PUT /api/settings). The
-- rename trigger is SECURITY DEFINER, as 117's tick trigger is, for one
-- reason: a subject is renamed by the browser, and the browser's role may
-- not write `settings` at all (the pack list lives there). It touches only
-- the renamed subject's own family (NEW.family_id, which the subject's
-- row-level security has already checked against the token) and only the
-- `schedule_pack_items` row and that family's lessons.
--
-- Additive: an older image neither names nor needs the column, and the
-- triggers do for it what it never did (a rename or a new bell time moves the
-- lessons), which is what its screens would have wanted.
--
-- Idempotent: ADD COLUMN IF NOT EXISTS, the constraint behind a catalogue
-- check, CREATE OR REPLACE for the functions and DROP/CREATE for the
-- triggers; a second run lands on the same objects and changes no row.

BEGIN;
SELECT pg_advisory_xact_lock(hashtext('tiedenwerk.126_schedule_bell_times'));

ALTER TABLE public.people
  ADD COLUMN IF NOT EXISTS schedule_periods JSONB;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'people_schedule_periods_array'
       AND conrelid = 'public.people'::regclass
  ) THEN
    ALTER TABLE public.people
      ADD CONSTRAINT people_schedule_periods_array
      CHECK (schedule_periods IS NULL OR jsonb_typeof(schedule_periods) = 'array');
  END IF;
END $$;

COMMENT ON COLUMN public.people.schedule_periods IS
  'This child''s own bell times, [{num, start, end}] like the schedule_periods '
  'setting; NULL means the family''s list. Writing it moves the child''s lessons '
  '(trigger schedule_retime_child).';

-- One day's lessons moved from one list of bell times to another. A lesson is
-- matched to its bell time by period number (`period` = `num`; `num` is an
-- identity that survives deletions, settings/schedule/page.tsx, #246). Only a
-- lesson whose period rings at a different time in the new list moves, and
-- only when it still sits on the old time: a lesson whose stored time already
-- differs from its bell (entered before an earlier bell edit, which never
-- moved lessons, or renumbered by the pre-#246 settings page while its time
-- stayed right) is the family's truth and is left alone.
CREATE OR REPLACE FUNCTION public.schedule_slots_retimed(p_slots JSONB, p_old JSONB, p_new JSONB)
RETURNS JSONB
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN p_slots IS NULL OR jsonb_typeof(p_slots) <> 'array'
      OR p_old IS NULL OR jsonb_typeof(p_old) <> 'array'
      OR p_new IS NULL OR jsonb_typeof(p_new) <> 'array'
      THEN p_slots
    ELSE COALESCE((
      SELECT jsonb_agg(
               CASE WHEN was.bell IS NOT NULL AND now.bell IS NOT NULL
                         AND (was.bell ->> 'start', was.bell ->> 'end')
                             IS DISTINCT FROM (now.bell ->> 'start', now.bell ->> 'end')
                         AND lesson.slot ->> 'start' = was.bell ->> 'start'
                         AND lesson.slot ->> 'end' = was.bell ->> 'end'
                    THEN lesson.slot || jsonb_build_object('start', now.bell ->> 'start',
                                                           'end', now.bell ->> 'end')
                    ELSE lesson.slot
               END
               ORDER BY lesson.ord)
        FROM jsonb_array_elements(p_slots) WITH ORDINALITY AS lesson(slot, ord)
        LEFT JOIN LATERAL (
          SELECT p AS bell FROM jsonb_array_elements(p_old) AS p
           WHERE jsonb_typeof(lesson.slot) = 'object' AND jsonb_typeof(p) = 'object'
             AND (p ->> 'num') = (lesson.slot ->> 'period')
             AND (p ->> 'start') ~ '^\d{2}:\d{2}$' AND (p ->> 'end') ~ '^\d{2}:\d{2}$'
           LIMIT 1
        ) AS was ON true
        LEFT JOIN LATERAL (
          SELECT p AS bell FROM jsonb_array_elements(p_new) AS p
           WHERE jsonb_typeof(lesson.slot) = 'object' AND jsonb_typeof(p) = 'object'
             AND (p ->> 'num') = (lesson.slot ->> 'period')
             AND (p ->> 'start') ~ '^\d{2}:\d{2}$' AND (p ->> 'end') ~ '^\d{2}:\d{2}$'
           LIMIT 1
        ) AS now ON true
    ), '[]'::jsonb)
  END
$$;

-- Whether a list of bell times has at least one usable entry. A child's own
-- list without one counts as no own list, as childPeriods in
-- src/lib/timetable.ts reads it.
CREATE OR REPLACE FUNCTION public.schedule_periods_usable(p_periods JSONB)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT p_periods IS NOT NULL AND jsonb_typeof(p_periods) = 'array' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_periods) AS p
     WHERE jsonb_typeof(p) = 'object'
       AND jsonb_typeof(p -> 'num') = 'number'
       AND (p ->> 'start') ~ '^\d{2}:\d{2}$' AND (p ->> 'end') ~ '^\d{2}:\d{2}$')
$$;

-- The family's list, or the app's default when the family never saved one.
-- The default is DEFAULT_PERIODS in src/lib/timetable.ts, and
-- e2e/schedule-bell-times-db.spec.ts holds the two to each other. A NULL
-- family has no list, so schedule_family_periods(NULL) is the default.
CREATE OR REPLACE FUNCTION public.schedule_family_periods(p_family_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(
    (SELECT s.value FROM public.settings s
      WHERE s.family_id = p_family_id AND s.key = 'schedule_periods'
        AND jsonb_typeof(s.value) = 'array'),
    '[{"num":1,"start":"08:00","end":"08:45"},{"num":2,"start":"08:50","end":"09:35"},{"num":3,"start":"09:50","end":"10:35"},{"num":4,"start":"10:40","end":"11:25"},{"num":5,"start":"11:40","end":"12:25"},{"num":6,"start":"12:30","end":"13:15"},{"num":7,"start":"14:00","end":"14:45"},{"num":8,"start":"14:50","end":"15:35"}]'::jsonb)
$$;

-- A child's own times set, changed or cleared: from the list they followed
-- to the one they follow now.
CREATE OR REPLACE FUNCTION public.schedule_retime_child()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  family JSONB := public.schedule_family_periods(NEW.family_id);
  was JSONB := CASE WHEN public.schedule_periods_usable(OLD.schedule_periods)
                    THEN OLD.schedule_periods ELSE family END;
  now JSONB := CASE WHEN public.schedule_periods_usable(NEW.schedule_periods)
                    THEN NEW.schedule_periods ELSE family END;
BEGIN
  UPDATE public.schedules sc
     SET time_slots = public.schedule_slots_retimed(sc.time_slots, was, now)
   WHERE sc.person_id = NEW.id
     AND sc.time_slots IS DISTINCT FROM public.schedule_slots_retimed(sc.time_slots, was, now);
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS schedule_retime_child ON public.people;
CREATE TRIGGER schedule_retime_child
  AFTER UPDATE OF schedule_periods ON public.people
  FOR EACH ROW
  WHEN (OLD.schedule_periods IS DISTINCT FROM NEW.schedule_periods)
  EXECUTE FUNCTION public.schedule_retime_child();

-- The family's list written: every child who follows it, from the old list
-- (the default when there was none) to the new one.
CREATE OR REPLACE FUNCTION public.schedule_retime_family()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  was JSONB;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.value IS NOT DISTINCT FROM NEW.value THEN
    RETURN NULL;
  END IF;
  IF jsonb_typeof(NEW.value) <> 'array' THEN
    RETURN NULL;
  END IF;
  was := CASE WHEN TG_OP = 'UPDATE' AND jsonb_typeof(OLD.value) = 'array'
              THEN OLD.value ELSE public.schedule_family_periods(NULL) END;
  UPDATE public.schedules sc
     SET time_slots = public.schedule_slots_retimed(sc.time_slots, was, NEW.value)
    FROM public.people p
   WHERE p.id = sc.person_id
     AND p.family_id = NEW.family_id
     AND NOT public.schedule_periods_usable(p.schedule_periods)
     AND sc.family_id = NEW.family_id
     AND sc.time_slots IS DISTINCT FROM public.schedule_slots_retimed(sc.time_slots, was, NEW.value);
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS schedule_retime_family ON public.settings;
CREATE TRIGGER schedule_retime_family
  AFTER INSERT OR UPDATE OF value ON public.settings
  FOR EACH ROW
  WHEN (NEW.key = 'schedule_periods')
  EXECUTE FUNCTION public.schedule_retime_family();

-- A subject renamed: its lessons and its pack-list entry go with it.
CREATE OR REPLACE FUNCTION public.subject_rename_lessons()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- Another subject still called that keeps the lessons: they may be its.
  IF EXISTS (
    SELECT 1 FROM public.subjects o
     WHERE o.family_id = NEW.family_id AND o.id <> NEW.id
       AND o.name = OLD.name AND o.deleted_at IS NULL
  ) THEN
    RETURN NULL;
  END IF;
  -- Renamed onto a name another live subject already has: merging two
  -- subjects' lessons is not a rename. The settings page refuses this name;
  -- the database does not guess.
  IF EXISTS (
    SELECT 1 FROM public.subjects o
     WHERE o.family_id = NEW.family_id AND o.id <> NEW.id
       AND lower(o.name) = lower(NEW.name) AND o.deleted_at IS NULL
  ) THEN
    RETURN NULL;
  END IF;

  UPDATE public.schedules sc
     SET time_slots = (
       SELECT jsonb_agg(
                CASE WHEN jsonb_typeof(lesson) = 'object' AND lesson ->> 'subject' = OLD.name
                     THEN lesson || jsonb_build_object('subject', NEW.name)
                     ELSE lesson
                END
                ORDER BY ord)
         FROM jsonb_array_elements(sc.time_slots) WITH ORDINALITY AS l(lesson, ord))
   WHERE sc.family_id = NEW.family_id
     AND jsonb_typeof(sc.time_slots) = 'array'
     AND sc.time_slots @> jsonb_build_array(jsonb_build_object('subject', OLD.name));

  UPDATE public.settings st
     SET value = (
       SELECT jsonb_agg(
                CASE WHEN jsonb_typeof(entry) = 'object' AND lower(entry ->> 'subject') = lower(OLD.name)
                     THEN entry || jsonb_build_object('subject', NEW.name)
                     ELSE entry
                END
                ORDER BY ord)
         FROM jsonb_array_elements(st.value) WITH ORDINALITY AS e(entry, ord))
   WHERE st.family_id = NEW.family_id
     AND st.key = 'schedule_pack_items'
     AND jsonb_typeof(st.value) = 'array'
     AND EXISTS (
       SELECT 1 FROM jsonb_array_elements(st.value) AS e(entry)
        WHERE jsonb_typeof(entry) = 'object' AND lower(entry ->> 'subject') = lower(OLD.name));
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS subject_rename_lessons ON public.subjects;
CREATE TRIGGER subject_rename_lessons
  AFTER UPDATE OF name ON public.subjects
  FOR EACH ROW
  WHEN (OLD.name IS DISTINCT FROM NEW.name)
  EXECUTE FUNCTION public.subject_rename_lessons();

COMMIT;

NOTIFY pgrst, 'reload schema';
