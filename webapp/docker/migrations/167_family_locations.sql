-- Tiedenwerk V5: explicit device-to-person location sharing.
-- Coordinates are server-only. Browser roles never access these tables directly.
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('tiedenwerk.110_family_locations'));

CREATE TABLE IF NOT EXISTS public.device_location_agents (
  device_id uuid PRIMARY KEY REFERENCES public.devices(id) ON DELETE CASCADE,
  family_id uuid NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  person_id uuid NOT NULL REFERENCES public.people(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  token_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_reported_at timestamptz,
  CONSTRAINT device_location_agents_token_hash_shape
    CHECK (token_hash IS NULL OR token_hash ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX IF NOT EXISTS device_location_agents_one_device_per_person
  ON public.device_location_agents(family_id, person_id) WHERE enabled = true;
CREATE INDEX IF NOT EXISTS device_location_agents_family
  ON public.device_location_agents(family_id, enabled);

CREATE TABLE IF NOT EXISTS public.device_locations (
  device_id uuid PRIMARY KEY REFERENCES public.devices(id) ON DELETE CASCADE,
  family_id uuid NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  accuracy_m double precision CHECK (accuracy_m IS NULL OR accuracy_m BETWEEN 0 AND 100000),
  altitude_m double precision,
  speed_mps double precision CHECK (speed_mps IS NULL OR speed_mps >= 0),
  heading_deg double precision CHECK (heading_deg IS NULL OR heading_deg BETWEEN 0 AND 360),
  battery_percent smallint CHECK (battery_percent IS NULL OR battery_percent BETWEEN 0 AND 100),
  address_label text,
  captured_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS device_locations_family_received
  ON public.device_locations(family_id, received_at DESC);

ALTER TABLE public.device_location_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_locations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS device_location_agents_family_scope ON public.device_location_agents;
CREATE POLICY device_location_agents_family_scope ON public.device_location_agents
  USING (family_id = public.current_family_id())
  WITH CHECK (family_id = public.current_family_id());
DROP POLICY IF EXISTS device_locations_family_scope ON public.device_locations;
CREATE POLICY device_locations_family_scope ON public.device_locations
  USING (family_id = public.current_family_id())
  WITH CHECK (family_id = public.current_family_id());

REVOKE ALL ON TABLE public.device_location_agents FROM PUBLIC;
REVOKE ALL ON TABLE public.device_locations FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.device_location_agents FROM anon;
    REVOKE ALL ON TABLE public.device_locations FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.device_location_agents FROM authenticated;
    REVOKE ALL ON TABLE public.device_locations FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.device_location_agents TO service_role;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.device_locations TO service_role;
  END IF;
END $$;
NOTIFY pgrst, 'reload schema';
COMMIT;
