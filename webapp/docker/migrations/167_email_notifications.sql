-- migrations/167_email_notifications.sql — reminders and news by email.
--
--   public.person_email_settings          a person's address and which mails
--                                         they want. A table of its own, not
--                                         columns of `people`: every screen of
--                                         the family reads and writes those.
--   public.notification_email_deliveries  which notification goes to whom by
--                                         mail, and how far that got. It holds
--                                         no address: the one that counts is
--                                         the person's when the mail goes out.
--   scheduled_notifications.mail_checked  whether it has been decided who gets
--                                         a queued notification by mail. Once,
--                                         when it comes due, so that a mail
--                                         server set up later sends nothing old.
--
-- The mail server's login is in integration_secrets.
--
-- Server only, like integration_secrets: the browser asks
-- /api/notifications/email-settings, which answers for the device's own person.
--
-- Additive and idempotent: two new tables, and a column whose default counts
-- everything queued before this as decided.

CREATE TABLE IF NOT EXISTS public.person_email_settings (
  person_id                    UUID PRIMARY KEY REFERENCES public.people(id) ON DELETE CASCADE,
  family_id                    UUID NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  email                        TEXT CHECK (length(email) <= 254),
  email_notifications_enabled  BOOLEAN NOT NULL DEFAULT false,
  email_shopping_collaborative BOOLEAN NOT NULL DEFAULT true,
  email_todo_collaborative     BOOLEAN NOT NULL DEFAULT true,
  email_todo_reminders         BOOLEAN NOT NULL DEFAULT true,
  email_calendar_reminders     BOOLEAN NOT NULL DEFAULT true,
  email_birthday_reminders     BOOLEAN NOT NULL DEFAULT true,
  email_meal_prep_reminders    BOOLEAN NOT NULL DEFAULT true,
  email_reward_requests        BOOLEAN NOT NULL DEFAULT true,
  created_at                   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS person_email_settings_family
  ON public.person_email_settings (family_id);

-- pending   waiting: for its time, for more of its kind, or for another try
-- claimed   a run has taken it; nothing was handed to the mail server yet
-- sending   being handed over. If the run ends here nobody knows whether the
--           mail went out, so it is not sent again.
-- sent      the mail server took it
-- failed    given up
-- skipped   no longer wanted or no longer true when it was its turn
CREATE TABLE IF NOT EXISTS public.notification_email_deliveries (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id       UUID NOT NULL REFERENCES public.families(id) ON DELETE CASCADE,
  notification_id UUID NOT NULL REFERENCES public.scheduled_notifications(id) ON DELETE CASCADE,
  person_id       UUID NOT NULL REFERENCES public.people(id) ON DELETE CASCADE,
  -- The mail it is part of, from the first try on: the same rows go out again
  -- under the same Message-ID.
  mail_id         UUID,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'claimed', 'sending', 'sent', 'failed', 'skipped')),
  attempt_count   INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error      TEXT,
  sent_at         TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (notification_id, person_id)
);
CREATE INDEX IF NOT EXISTS notification_email_deliveries_due
  ON public.notification_email_deliveries (next_attempt_at, created_at)
  WHERE status IN ('pending', 'claimed', 'sending');
CREATE INDEX IF NOT EXISTS notification_email_deliveries_family
  ON public.notification_email_deliveries (family_id);
CREATE INDEX IF NOT EXISTS notification_email_deliveries_person
  ON public.notification_email_deliveries (person_id);

-- Added as true, which existing rows keep, then false for new ones.
ALTER TABLE public.scheduled_notifications
  ADD COLUMN IF NOT EXISTS mail_checked BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.scheduled_notifications ALTER COLUMN mail_checked SET DEFAULT false;
CREATE INDEX IF NOT EXISTS scheduled_notifications_mail_unchecked
  ON public.scheduled_notifications (scheduled_for) WHERE NOT mail_checked;

ALTER TABLE public.person_email_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_email_deliveries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.person_email_settings FROM PUBLIC;
REVOKE ALL ON TABLE public.notification_email_deliveries FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.person_email_settings FROM anon;
    REVOKE ALL ON TABLE public.notification_email_deliveries FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.person_email_settings FROM authenticated;
    REVOKE ALL ON TABLE public.notification_email_deliveries FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    REVOKE ALL ON TABLE public.person_email_settings FROM service_role;
    REVOKE ALL ON TABLE public.notification_email_deliveries FROM service_role;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.person_email_settings TO service_role;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notification_email_deliveries TO service_role;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
