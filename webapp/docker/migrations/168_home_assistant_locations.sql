-- Replace V5's native companion location source with the household's existing
-- Home Assistant device_tracker entities. One tracker per person and vice versa.
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('tiedenwerk.111_home_assistant_locations'));
CREATE TABLE IF NOT EXISTS public.family_person_location_sources (
  family_id uuid NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  person_id uuid NOT NULL REFERENCES public.people(id) ON DELETE CASCADE,
  tracker_entity_id text NOT NULL,
  battery_entity_id text,
  battery_state_entity_id text,
  geocoded_entity_id text,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (family_id, person_id),
  CONSTRAINT family_person_location_tracker_shape CHECK (tracker_entity_id ~ '^device_tracker\.[a-z0-9_]+$'),
  CONSTRAINT family_person_location_battery_shape CHECK (battery_entity_id IS NULL OR battery_entity_id ~ '^sensor\.[a-z0-9_]+$'),
  CONSTRAINT family_person_location_battery_state_shape CHECK (battery_state_entity_id IS NULL OR battery_state_entity_id ~ '^sensor\.[a-z0-9_]+$'),
  CONSTRAINT family_person_location_geocoded_shape CHECK (geocoded_entity_id IS NULL OR geocoded_entity_id ~ '^sensor\.[a-z0-9_]+$')
);
CREATE UNIQUE INDEX IF NOT EXISTS family_person_location_one_tracker
  ON public.family_person_location_sources(family_id, tracker_entity_id) WHERE enabled;
ALTER TABLE public.family_person_location_sources ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS family_person_location_sources_scope ON public.family_person_location_sources;
CREATE POLICY family_person_location_sources_scope ON public.family_person_location_sources
  USING (family_id = public.current_family_id())
  WITH CHECK (family_id = public.current_family_id());
REVOKE ALL ON TABLE public.family_person_location_sources FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE public.family_person_location_sources FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE public.family_person_location_sources FROM authenticated; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.family_person_location_sources TO service_role; END IF;
END $$;
NOTIFY pgrst, 'reload schema';
COMMIT;
