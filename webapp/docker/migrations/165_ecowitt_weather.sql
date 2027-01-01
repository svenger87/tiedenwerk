-- Ecowitt station history and family-specific sensor labels/roles.
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('tiedenwerk.108_ecowitt_weather'));

CREATE TABLE IF NOT EXISTS public.ecowitt_observations (
  id bigserial PRIMARY KEY,
  family_id uuid NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  sensor_key text NOT NULL CHECK (length(sensor_key) BETWEEN 1 AND 300),
  value double precision NOT NULL,
  unit text,
  observed_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (family_id, sensor_key, observed_at)
);
CREATE INDEX IF NOT EXISTS ecowitt_observations_history
  ON public.ecowitt_observations (family_id, sensor_key, observed_at DESC);

CREATE TABLE IF NOT EXISTS public.ecowitt_sensor_mappings (
  family_id uuid NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  sensor_key text NOT NULL CHECK (length(sensor_key) BETWEEN 1 AND 300),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
  role text NOT NULL DEFAULT 'unassigned'
    CHECK (role IN ('outdoor','indoor','garden_hut','temperature_humidity','rain','wind','solar_uv','lightning','battery','custom','unassigned')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (family_id, sensor_key)
);

ALTER TABLE public.ecowitt_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ecowitt_sensor_mappings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ecowitt_observations_family_scope ON public.ecowitt_observations;
CREATE POLICY ecowitt_observations_family_scope ON public.ecowitt_observations
  USING (family_id = public.current_family_id())
  WITH CHECK (family_id = public.current_family_id());
DROP POLICY IF EXISTS ecowitt_sensor_mappings_family_scope ON public.ecowitt_sensor_mappings;
CREATE POLICY ecowitt_sensor_mappings_family_scope ON public.ecowitt_sensor_mappings
  USING (family_id = public.current_family_id())
  WITH CHECK (family_id = public.current_family_id());

REVOKE ALL ON TABLE public.ecowitt_observations FROM PUBLIC;
REVOKE ALL ON TABLE public.ecowitt_sensor_mappings FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.ecowitt_observations FROM anon;
    REVOKE ALL ON TABLE public.ecowitt_sensor_mappings FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.ecowitt_observations FROM authenticated;
    REVOKE ALL ON TABLE public.ecowitt_sensor_mappings FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ecowitt_observations TO service_role;
    GRANT USAGE, SELECT ON SEQUENCE public.ecowitt_observations_id_seq TO service_role;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ecowitt_sensor_mappings TO service_role;
  END IF;
END $$;
NOTIFY pgrst, 'reload schema';
COMMIT;
