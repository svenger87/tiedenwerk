-- Per-sensor visibility on the home weather widget. Existing mappings remain visible in settings.
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('tiedenwerk.109_ecowitt_widget_preferences'));
ALTER TABLE public.ecowitt_sensor_mappings
  ADD COLUMN IF NOT EXISTS show_on_widget boolean NOT NULL DEFAULT false;
NOTIFY pgrst, 'reload schema';
COMMIT;
