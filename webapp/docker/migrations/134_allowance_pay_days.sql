-- The allowance is paid for a day, not at a moment.
--
-- The allowance job compared the UTC weekday with the chosen one and counted
-- from the moment of the last payment. So a server that was off on the pay day
-- skipped the payment, a family west of Greenwich was paid the evening before
-- the day it had chosen, and a payment "on the 1st of the month" could not be
-- said at all. The job (lib/pocket-money/runs.ts) now works in days on the
-- family's calendar and needs three things remembered per account:
--
--   last_allowance_due    the pay day the last payment was FOR. The next pay
--                         day is counted from it, so neither a late payment nor
--                         a change of the family's time zone moves or repeats one.
--   allowance_since       pay days before this one were not missed: the day the
--                         schedule was last changed, the allowance switched on,
--                         or the child restored from the recycle bin. Kept by
--                         the two triggers below. Without it a weekly allowance
--                         switched on on Wednesday would pay for last Saturday.
--   allowance_month_day   paid monthly on this day (the month's last day when
--                         it is shorter); NULL: every allowance_interval_days
--                         on allowance_day_of_week, as before.
--
-- Additive and idempotent: safe to re-run.

ALTER TABLE public.pocket_money_accounts
  ADD COLUMN IF NOT EXISTS last_allowance_due DATE,
  ADD COLUMN IF NOT EXISTS allowance_since DATE,
  ADD COLUMN IF NOT EXISTS allowance_month_day INTEGER;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.pocket_money_accounts'::regclass
      AND conname = 'pocket_money_accounts_allowance_month_day_check') THEN
    ALTER TABLE public.pocket_money_accounts
      ADD CONSTRAINT pocket_money_accounts_allowance_month_day_check
      CHECK (allowance_month_day BETWEEN 1 AND 31);
  END IF;
END $$;

-- Until now a payment was always made on its pay day by the UTC calendar.
UPDATE public.pocket_money_accounts
   SET last_allowance_due = (last_allowance_at AT TIME ZONE 'UTC')::DATE
 WHERE last_allowance_due IS NULL AND last_allowance_at IS NOT NULL;
-- Nothing from before this update is paid late.
UPDATE public.pocket_money_accounts
   SET allowance_since = public.family_today(family_id)
 WHERE allowance_since IS NULL;

CREATE OR REPLACE FUNCTION public.pocket_money_allowance_since()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.allowance_since := coalesce(NEW.allowance_since, public.family_today(NEW.family_id));
  ELSIF NEW.allowance_day_of_week IS DISTINCT FROM OLD.allowance_day_of_week
     OR NEW.allowance_interval_days IS DISTINCT FROM OLD.allowance_interval_days
     OR NEW.allowance_month_day IS DISTINCT FROM OLD.allowance_month_day
     OR (NEW.weekly_allowance_cents > 0 AND OLD.weekly_allowance_cents <= 0) THEN
    NEW.allowance_since := public.family_today(NEW.family_id);
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS pocket_money_accounts_allowance_since ON public.pocket_money_accounts;
CREATE TRIGGER pocket_money_accounts_allowance_since
BEFORE INSERT OR UPDATE ON public.pocket_money_accounts
FOR EACH ROW EXECUTE FUNCTION public.pocket_money_allowance_since();

-- A child in the recycle bin is paid nothing, and nothing afterwards for the
-- time spent there.
CREATE OR REPLACE FUNCTION public.people_restored_allowance_since()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.pocket_money_accounts
     SET allowance_since = public.family_today(NEW.family_id)
   WHERE person_id = NEW.id;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS people_restored_allowance_since ON public.people;
CREATE TRIGGER people_restored_allowance_since
AFTER UPDATE OF deleted_at ON public.people
FOR EACH ROW WHEN (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
EXECUTE FUNCTION public.people_restored_allowance_since();

-- 063's pay_pocket_money_allowance with the pay day it is for. The claim holds
-- twice over: last_allowance_at is still what the job read, and the pay day is
-- later than the last one paid for. The day only ever moves forward, so no
-- retry, restart or change of clock can pay for one twice.
CREATE OR REPLACE FUNCTION public.pay_pocket_money_allowance_for(
  p_account_id UUID,
  p_amount_cents INTEGER,
  p_note TEXT,
  p_expected_last TIMESTAMPTZ,
  p_due DATE
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_family UUID;
  v_result JSONB;
BEGIN
  IF p_due IS NULL THEN
    RAISE EXCEPTION 'p_due is required' USING ERRCODE = '22023';
  END IF;
  UPDATE public.pocket_money_accounts
     SET last_allowance_at = now(), last_allowance_due = p_due
   WHERE id = p_account_id
     AND last_allowance_at IS NOT DISTINCT FROM p_expected_last
     AND (last_allowance_due IS NULL OR last_allowance_due < p_due)
  RETURNING family_id INTO v_family;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_paid');
  END IF;
  v_result := public.book_pocket_money(v_family, p_account_id, p_amount_cents, 'allowance', p_note);
  IF NOT (v_result->>'ok')::BOOLEAN THEN
    -- Undo the claim with the rest: nothing was paid.
    RAISE EXCEPTION 'allowance not booked: %', v_result->>'error' USING ERRCODE = 'P0001';
  END IF;
  RETURN v_result;
END;
$$;

-- What a build from before this one calls (it pays on the UTC day): kept, so
-- that going back to it for a while also remembers the day it paid for. That
-- build does not know allowance_month_day and would pay a monthly allowance
-- every allowance_interval_days, so for those accounts the answer is the one it
-- passes over in silence. The pay day stays open and is paid after the update.
CREATE OR REPLACE FUNCTION public.pay_pocket_money_allowance(
  p_account_id UUID,
  p_amount_cents INTEGER,
  p_note TEXT,
  p_expected_last TIMESTAMPTZ
) RETURNS JSONB
LANGUAGE sql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.pocket_money_accounts
                  WHERE id = p_account_id AND allowance_month_day IS NOT NULL)
      THEN jsonb_build_object('ok', false, 'error', 'already_paid')
    ELSE public.pay_pocket_money_allowance_for(
      p_account_id, p_amount_cents, p_note, p_expected_last, (now() AT TIME ZONE 'UTC')::DATE)
  END;
$$;

REVOKE ALL ON FUNCTION public.pay_pocket_money_allowance_for(UUID, INTEGER, TEXT, TIMESTAMPTZ, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.pay_pocket_money_allowance_for(UUID, INTEGER, TEXT, TIMESTAMPTZ, DATE) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pay_pocket_money_allowance_for(UUID, INTEGER, TEXT, TIMESTAMPTZ, DATE) TO service_role;

NOTIFY pgrst, 'reload schema';
