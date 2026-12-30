-- migrations/165_register_device.sql — a device is registered once.
--
-- Joining looked for the device and then added it, in two requests, so two
-- joins at the same moment (a double tap, two tabs) both found nothing and
-- left two entries in the device list. register_device() does both behind a
-- lock on this device in this family: the second join waits for the first and
-- gets its entry. When a device has several entries from before, it is the
-- oldest, the one the join route has always picked.
--
-- Not a unique index: households may have such pairs already, the index could
-- not be built there, and which of the two to delete is not this file's to
-- decide. No row is read, changed or removed here.
--
-- Called by the server only (api/session/join). Additive and idempotent: one
-- new function.

CREATE OR REPLACE FUNCTION public.register_device(
  p_family_id    UUID,
  p_hardware_id  TEXT,
  p_name         TEXT,
  p_fingerprint  TEXT DEFAULT NULL,
  p_user_agent   TEXT DEFAULT NULL,
  p_is_kiosk     BOOLEAN DEFAULT false
) RETURNS public.devices
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  found_or_new public.devices;
BEGIN
  -- Held to the end of this one call. The next statement sees what the holder
  -- before us wrote (READ COMMITTED, a new snapshot for each statement).
  PERFORM pg_advisory_xact_lock(hashtextextended('tiedenwerk.register_device:' || p_family_id::text || ':' || p_hardware_id, 0));

  SELECT * INTO found_or_new FROM public.devices
   WHERE family_id = p_family_id AND hardware_id = p_hardware_id
   ORDER BY created_at, id LIMIT 1;
  IF FOUND THEN
    RETURN found_or_new;
  END IF;

  INSERT INTO public.devices (family_id, hardware_id, name, fingerprint, user_agent, is_kiosk)
  VALUES (p_family_id, p_hardware_id, p_name, p_fingerprint, p_user_agent, p_is_kiosk)
  RETURNING * INTO found_or_new;
  RETURN found_or_new;
END $$;

REVOKE ALL ON FUNCTION public.register_device(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.register_device(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.register_device(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN) FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.register_device(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN) TO service_role;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
