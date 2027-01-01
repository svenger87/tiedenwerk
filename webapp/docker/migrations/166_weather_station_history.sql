-- migrations/166_weather_station_history.sql — the last two days of a family's own weather station.
--
-- Whether the pressure rises or falls needs the value from three hours ago,
-- and today's measured range the values since midnight. The server writes a
-- row at most every five minutes while the weather is being shown, and
-- deletes what is older than 48 hours as it goes
-- (lib/weather-station/history.ts). Nothing else is kept: no other measure
-- and no sensor inside the house.
--
-- Server only, like home_assistant_contact: the browser asks /api/weather.
-- Additive and idempotent: one new table.

CREATE TABLE IF NOT EXISTS public.weather_station_history (
  family_id      UUID NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  measured_at    TIMESTAMPTZ NOT NULL,
  pressure_hpa   DOUBLE PRECISION,
  temperature_c  DOUBLE PRECISION,
  PRIMARY KEY (family_id, measured_at)
);

ALTER TABLE public.weather_station_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.weather_station_history FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.weather_station_history FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.weather_station_history FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    REVOKE ALL ON TABLE public.weather_station_history FROM service_role;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.weather_station_history TO service_role;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
