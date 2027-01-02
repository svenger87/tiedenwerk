-- Idempotent per-person delivery records for the daily due-todo email.
BEGIN;
SELECT pg_advisory_xact_lock(hashtext('tiedenwerk.134_email_todo_daily_deliveries'));

CREATE TABLE IF NOT EXISTS public.notification_email_todo_daily_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id UUID NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES public.people(id) ON DELETE CASCADE,
  reminder_date DATE NOT NULL,
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(family_id, person_id, reminder_date)
);
CREATE INDEX IF NOT EXISTS notification_email_todo_daily_due
  ON public.notification_email_todo_daily_deliveries(next_attempt_at)
  WHERE status IN ('pending','failed');
ALTER TABLE public.notification_email_todo_daily_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_email_todo_daily_deliveries FROM PUBLIC, anon, authenticated;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.notification_email_todo_daily_deliveries TO service_role;
  END IF;
END $$;
NOTIFY pgrst, 'reload schema';
COMMIT;
