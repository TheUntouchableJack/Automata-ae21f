-- Owner onboarding emails actually move, and owners who never confirm get a reminder (2026-12-06)
--
-- Plan new-sign-up-how-nested-harp. Found 2026-12-06: no owner has ever received an onboarding email
-- after the welcome. royalty-self-growth claimed each owner's onboarding row on its first nightly run,
-- left it (the welcome counts as "sent today") without releasing the claim, and only ever claimed
-- unclaimed rows: every onboarding row since July sat at step 1 under a dead run's id. The step delays
-- had also become 0 when the steps moved to automation_definitions (delay_minutes 0, no delay_hours).
--
-- Jay, 2026-12-06: "go, but hold off on emails". Both owner emails below start HELD: each run records
-- who would get what (self_growth_log 'lifecycle_email_held', status 'skipped') and sends nothing.
-- To send:  UPDATE automation_sequences SET hold_sends = false WHERE sequence_key = 'onboarding';
--           UPDATE automation_sequences SET hold_sends = false WHERE sequence_key = 'confirm_reminder';
--
--   1. automation_sequences.hold_sends: the switch.
--   2. The onboarding drip: delays from sign-up are day 1, 3, 7 and 14 again. Step 3 was "Meet Royal,
--      your AI assistant" (Royal AI is off); it is now "publish your app", skipped once an app is
--      published. Every claim is released.
--   3. Owners who signed up before 2026-12-01, and internal (test) orgs: their drip is closed, so the
--      fix doesn't email people who signed up months ago (Jay writes to them himself).
--   4. confirm_reminders + confirm_reminder_candidates() + claim_confirm_reminder(): service role only.
--   5. cron 'confirm-reminder-hourly' → confirm-reminder (verify_jwt = false, no key: it trusts no
--      input and sends only what is due, at most two reminders per owner, within 3 days of sign-up).

-- ===== pre-flight =====
DO $$
BEGIN
    IF to_regclass('public.automation_sequences') IS NULL OR to_regclass('public.automation_sequence_state') IS NULL
       OR to_regclass('public.automation_definitions') IS NULL THEN
        RAISE EXCEPTION 'pre-flight: the drip tables are missing.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.automation_definitions
                   WHERE sequence_key = 'onboarding' AND sequence_step = 3
                     AND template_key IN ('onboarding_meet_royal', 'onboarding_publish')) THEN
        RAISE EXCEPTION 'pre-flight: onboarding step 3 is not Meet Royal (or this file''s Publish). Not changing it.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                   WHERE n.nspname = 'net' AND p.proname = 'http_post') THEN
        RAISE EXCEPTION 'pre-flight: net.http_post (pg_net) is missing.';
    END IF;
    IF to_regclass('cron.job') IS NULL THEN
        RAISE EXCEPTION 'pre-flight: pg_cron is missing.';
    END IF;
END $$;

-- ===== 1. the switch =====
ALTER TABLE public.automation_sequences ADD COLUMN IF NOT EXISTS hold_sends BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN public.automation_sequences.hold_sends IS
    'true: each run records who would get which email (self_growth_log lifecycle_email_held) and sends nothing.';

-- ===== 2. the onboarding drip =====
UPDATE public.automation_definitions SET delay_minutes = 1440, updated_at = now()
WHERE sequence_key = 'onboarding' AND sequence_step = 2;

UPDATE public.automation_definitions
SET template_key  = 'onboarding_publish',
    name          = 'Onboarding: Publish your app',
    description   = 'Owners whose loyalty app is still a draft: publish it (Day 3)',
    action_config = jsonb_set(COALESCE(action_config, '{}'::jsonb), '{template_key}', '"onboarding_publish"'),
    target_filter = '{"skip_condition": "has_published_app"}'::jsonb,
    delay_minutes = 4320,
    updated_at    = now()
WHERE sequence_key = 'onboarding' AND sequence_step = 3;

UPDATE public.automation_definitions SET delay_minutes = 10080, updated_at = now()
WHERE sequence_key = 'onboarding' AND sequence_step = 4;

UPDATE public.automation_definitions SET delay_minutes = 20160, updated_at = now()
WHERE sequence_key = 'onboarding' AND sequence_step = 5;

UPDATE public.automation_sequences
SET hold_sends = true,
    updated_at = now(),
    steps = '[
      {"step": 1, "template_key": "welcome", "delay_hours": 0, "skip_condition": null,
       "note": "Sent by the auth.users triggers on confirmation, not by the nightly loop"},
      {"step": 2, "template_key": "onboarding_create_app", "delay_hours": 24, "skip_condition": "has_customer_app"},
      {"step": 3, "template_key": "onboarding_publish", "delay_hours": 72, "skip_condition": "has_published_app"},
      {"step": 4, "template_key": "onboarding_add_customers", "delay_hours": 168, "skip_condition": "has_customers"},
      {"step": 5, "template_key": "onboarding_checkin", "delay_hours": 336, "skip_condition": "has_ten_members"}
    ]'::jsonb
WHERE sequence_key = 'onboarding';

-- Every claim a finished run left behind.
UPDATE public.automation_sequence_state
SET processing_instance = NULL, processing_started_at = NULL
WHERE completed_at IS NULL AND processing_instance IS NOT NULL;

-- ===== 3. close the drip for earlier owners and test orgs =====
UPDATE public.automation_sequence_state s
SET completed_at = now()
FROM public.organizations o
WHERE s.organization_id = o.id
  AND s.sequence_key = 'onboarding'
  AND s.completed_at IS NULL
  AND (s.started_at < '2026-12-01T00:00:00Z' OR o.is_internal);

-- ===== 4. confirm-email reminders =====
INSERT INTO public.automation_sequences (sequence_key, name, description, is_active, hold_sends, steps)
VALUES (
    'confirm_reminder',
    'Confirm-email reminder',
    'Owners who have not confirmed their email: a reminder 1 hour and 1 day after sign-up (confirm-reminder, hourly)',
    true,
    true,
    '[{"step": 1, "template_key": "confirm_reminder", "delay_hours": 1},
      {"step": 2, "template_key": "confirm_reminder", "delay_hours": 24}]'::jsonb
)
ON CONFLICT (sequence_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.confirm_reminders (
    user_id    UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    stage      SMALLINT NOT NULL CHECK (stage IN (1, 2)),
    status     TEXT NOT NULL CHECK (status IN ('held', 'sending', 'sent', 'failed')),
    resend_id  TEXT,
    error      TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, stage)
);
ALTER TABLE public.confirm_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.confirm_reminders FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.confirm_reminders TO service_role;

-- Owners signed up in the last 3 days who haven't confirmed, never test orgs, with the stages
-- already sent (a held stage doesn't count).
CREATE OR REPLACE FUNCTION public.confirm_reminder_candidates()
RETURNS TABLE (
    user_id UUID,
    email TEXT,
    first_name TEXT,
    created_at TIMESTAMPTZ,
    email_confirmed_at TIMESTAMPTZ,
    user_type TEXT,
    sent_stages SMALLINT[],
    held_stages SMALLINT[]
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
    SELECT u.id,
           u.email::TEXT,
           u.raw_user_meta_data->>'first_name',
           u.created_at,
           u.email_confirmed_at,
           u.raw_user_meta_data->>'user_type',
           COALESCE((SELECT array_agg(r.stage ORDER BY r.stage) FROM public.confirm_reminders r
                     WHERE r.user_id = u.id AND r.status <> 'held'), '{}'::SMALLINT[]),
           COALESCE((SELECT array_agg(r.stage ORDER BY r.stage) FROM public.confirm_reminders r
                     WHERE r.user_id = u.id AND r.status = 'held'), '{}'::SMALLINT[])
    FROM auth.users u
    WHERE u.email_confirmed_at IS NULL
      AND u.email IS NOT NULL
      AND u.created_at > now() - interval '72 hours'
      AND NOT EXISTS (
          SELECT 1 FROM public.organization_members m
          JOIN public.organizations o ON o.id = m.organization_id
          WHERE m.user_id = u.id AND o.is_internal
      )
    ORDER BY u.created_at
    LIMIT 200;
$$;
REVOKE ALL ON FUNCTION public.confirm_reminder_candidates() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_reminder_candidates() TO service_role;

-- One caller gets each (user, stage). Held: recorded once (true the first time, so it is logged once).
-- Live: true only for the caller that turns a missing or held row into 'sending'.
CREATE OR REPLACE FUNCTION public.claim_confirm_reminder(p_user_id UUID, p_stage SMALLINT, p_held BOOLEAN)
RETURNS BOOLEAN
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH claimed AS (
        INSERT INTO public.confirm_reminders AS r (user_id, stage, status)
        VALUES (p_user_id, p_stage, CASE WHEN p_held THEN 'held' ELSE 'sending' END)
        ON CONFLICT (user_id, stage) DO UPDATE
            SET status = 'sending', updated_at = now()
            WHERE r.status = 'held' AND NOT p_held
        RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM claimed);
$$;
REVOKE ALL ON FUNCTION public.claim_confirm_reminder(UUID, SMALLINT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_confirm_reminder(UUID, SMALLINT, BOOLEAN) TO service_role;

-- ===== 5. hourly job =====
DO $$
BEGIN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'confirm-reminder-hourly';
END $$;

SELECT cron.schedule(
    'confirm-reminder-hourly',
    '17 * * * *',
    $$
    SELECT net.http_post(
        url := 'https://vhpmmfhfwnpmavytoomd.supabase.co/functions/v1/confirm-reminder',
        headers := '{"Content-Type":"application/json"}'::jsonb,
        body := '{}'::jsonb,
        timeout_milliseconds := 60000
    ) AS request_id;
    $$
);
