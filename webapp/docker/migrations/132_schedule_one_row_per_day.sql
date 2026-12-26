-- migrations/132_schedule_one_row_per_day.sql
-- One row per child and weekday in `schedules`.
--
-- The timetable is stored as one row per day, but nothing said so to the
-- database. When the read before a save failed, the app took the day for
-- empty and inserted a second row; from then on every save of that day failed
-- its read and added another. The page showed whichever row came first.
--
-- Rows for the same child and weekday are joined into the oldest: every lesson
-- is kept, and for a period that is in more than one row the newest row's
-- lesson, the one typed last. Then a unique index keeps it at one.
--
-- An older image keeps working: it reads and updates the one row, and its
-- insert for a day that has a row is refused instead of doubling the day.
--
-- Idempotent: with one row per day nothing is joined or deleted, and the
-- index is IF NOT EXISTS.

BEGIN;
SELECT pg_advisory_xact_lock(hashtext('tiedenwerk.132_schedule_one_row_per_day'));
-- No save may add a row between the join and the index.
LOCK TABLE public.schedules IN SHARE ROW EXCLUSIVE MODE;

WITH ranked AS (
  SELECT id, time_slots,
         first_value(id) OVER (PARTITION BY family_id, person_id, day_of_week ORDER BY created_at NULLS FIRST, id) AS keep,
         row_number() OVER (PARTITION BY family_id, person_id, day_of_week ORDER BY created_at NULLS FIRST, id) AS age,
         count(*) OVER (PARTITION BY family_id, person_id, day_of_week) AS copies
    FROM public.schedules
), lessons AS (
  SELECT DISTINCT ON (r.keep, coalesce(l.slot ->> 'period', l.slot::text)) r.keep, l.slot
    FROM ranked r
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(r.time_slots) = 'array' THEN r.time_slots ELSE '[]'::jsonb END) AS l(slot)
   WHERE r.copies > 1
   ORDER BY r.keep, coalesce(l.slot ->> 'period', l.slot::text), r.age DESC
), joined AS (
  SELECT keep,
         jsonb_agg(slot ORDER BY CASE WHEN jsonb_typeof(slot -> 'period') = 'number' THEN (slot ->> 'period')::numeric END NULLS LAST,
                                 slot ->> 'start') AS time_slots
    FROM lessons
   GROUP BY keep
)
UPDATE public.schedules s
   SET time_slots = joined.time_slots
  FROM joined
 WHERE s.id = joined.keep;

DELETE FROM public.schedules s
 USING public.schedules older
 WHERE older.family_id = s.family_id
   AND older.person_id = s.person_id
   AND older.day_of_week = s.day_of_week
   AND (coalesce(older.created_at, '-infinity'), older.id) < (coalesce(s.created_at, '-infinity'), s.id);

CREATE UNIQUE INDEX IF NOT EXISTS schedules_one_row_per_day
  ON public.schedules (family_id, person_id, day_of_week);

COMMIT;
