-- migrations/168_birthday_blank_years.sql — birthdays whose year was left
-- blank before migration 102 stop showing an age.
--
-- Until 102 the form stored a blank birth year as the year it was entered in,
-- and "no year" was read off that by comparing the stored year with today's.
-- From the next 1 January such a row reads as a birth year: an adult entered
-- without a year in 2026 "turns 1" in 2027. 102 stores a blank year as 2400
-- from then on, and left the rows already there as they were.
--
-- This marks them: a row entered before 102 was applied here, whose stored
-- year is the year it was entered in, gets year_known = false. Every reader
-- already shows no age for that (lib/birthday.ts hasBirthYear). Its date is
-- NOT changed: some of these are babies really born that year, and the
-- birthdays page asks the family which (lib/birthday-list.ts unsureYears).
--
-- year_known was set by the trigger from the date alone, which would undo the
-- mark at the next write to the row (a new photo, a sync). The trigger now
-- leaves the flag as written while the date stays as it is. The family answers by
-- setting year_known = true (the year is right) or by storing the date in
-- 2400 (nobody knows). 2400 is still always false, and a changed date still
-- decides for itself.
--
-- Additive and idempotent: no date changes, and once this file is recorded a
-- second run marks nothing, so an answered "the year is right" stays.

CREATE OR REPLACE FUNCTION public.birthdays_set_year_known()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF EXTRACT(YEAR FROM NEW.date) = 2400 THEN
    NEW.year_known := false;
  ELSIF TG_OP = 'INSERT' THEN
    -- A restored backup brings the mark along.
    NEW.year_known := COALESCE(NEW.year_known, true);
  ELSIF NEW.date = OLD.date THEN
    NEW.year_known := COALESCE(NEW.year_known, OLD.year_known);
  ELSE
    NEW.year_known := true;
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE
  since timestamptz;
BEGIN
  IF to_regclass('tiedenwerk.schema_migrations') IS NULL
     OR EXISTS (SELECT 1 FROM tiedenwerk.schema_migrations WHERE name = '168_birthday_blank_years.sql') THEN
    RETURN;
  END IF;
  SELECT applied_at INTO since FROM tiedenwerk.schema_migrations WHERE name = '102_birthday_year_known.sql';
  IF since IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.birthdays
     SET year_known = false
   WHERE year_known
     AND created_at < since
     AND EXTRACT(YEAR FROM date) = EXTRACT(YEAR FROM created_at);
END $$;

NOTIFY pgrst, 'reload schema';
