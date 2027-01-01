-- Per-person email preferences and an idempotent, retryable email outbox.
-- SMTP credentials are kept separately in integration_secrets (service role only).
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('tiedenwerk.167_email_notifications'));

ALTER TABLE public.people
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS email_notifications_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS email_shopping_collaborative BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS email_todo_collaborative BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS email_todo_reminders BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS email_calendar_reminders BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS email_birthday_reminders BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS email_meal_prep_reminders BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS email_reward_requests BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS public.notification_email_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id UUID NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  notification_id UUID NOT NULL REFERENCES public.scheduled_notifications(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES public.people(id) ON DELETE CASCADE,
  recipient TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(notification_id, person_id)
);

CREATE INDEX IF NOT EXISTS notification_email_deliveries_due
  ON public.notification_email_deliveries(next_attempt_at, created_at)
  WHERE status IN ('pending','failed');
CREATE INDEX IF NOT EXISTS people_email_reminders_enabled
  ON public.people(family_id)
  WHERE email_notifications_enabled = true AND email IS NOT NULL AND deleted_at IS NULL;

ALTER TABLE public.notification_email_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_email_deliveries FROM PUBLIC, anon, authenticated;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.notification_email_deliveries TO service_role;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.claim_notification_email_deliveries(p_limit INTEGER DEFAULT 25)
RETURNS SETOF public.notification_email_deliveries
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.notification_email_deliveries
  SET status = 'failed', last_error = 'worker timed out after final attempt', updated_at = now()
  WHERE status = 'sending' AND attempt_count >= 5 AND updated_at < now() - interval '10 minutes';

  RETURN QUERY
  WITH candidates AS (
    SELECT id FROM public.notification_email_deliveries
    WHERE ((status IN ('pending','failed') AND next_attempt_at <= now())
       OR (status = 'sending' AND updated_at < now() - interval '10 minutes'))
      AND attempt_count < 5
    ORDER BY next_attempt_at, created_at
    FOR UPDATE SKIP LOCKED
    LIMIT LEAST(GREATEST(p_limit, 1), 100)
  )
  UPDATE public.notification_email_deliveries d
  SET status = 'sending', attempt_count = d.attempt_count + 1, updated_at = now()
  FROM candidates c WHERE d.id = c.id
  RETURNING d.*;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_notification_email_deliveries(INTEGER) FROM PUBLIC, anon, authenticated;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.claim_notification_email_deliveries(INTEGER) TO service_role;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
