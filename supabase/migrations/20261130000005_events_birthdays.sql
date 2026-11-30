-- Round D (plan create-the-plan-calm-liskov, 2026-11-30): welcome and tier emails from app_events; birthdays.
--
-- Found 2026-11-30: member events never reached automation-engine. The four HTTP triggers
-- (20260210000001) send current_setting('…service_role_key'), which is unset, so the engine answers
-- 401. They are left alone on purpose (the visit trigger broke check-in for 9 months last time).
-- But the events are already written where the engine can read them:
--   join_app (20261122000002)       → app_events 'member_joined' for every new member
--   award_points (20260902000001)   → app_events 'tier_upgrade' {old_tier, new_tier} on every tier change
-- and app_events.processed / processed_at exist, unused. So:
--
-- 1. Old events are marked processed: no existing member gets a welcome or tier email late.
-- 2. claim_automation_events(limit): service_role only; marks a batch processed and hands it back,
--    oldest first (FOR UPDATE SKIP LOCKED, so two runs never claim the same event).
-- 3. A job every 2 minutes calls the engine's 'events' mode, only when there is something to claim.
-- 4. Template copies: the tier email goes by email (the template said push; nothing sends push), and
--    a birthday can't be sent twice in a year (max_frequency_days 300). Existing org copies get the same.
-- 5. New loyalty apps get Win-Back, Welcome, Tier and Birthday ON. Existing loyalty apps get the new
--    three OFF, ready on the Automations page.
-- 6. Birthdays: app_members.birth_month / birth_day (no year), set and read by the member's session
--    only (member_set_birthday / member_get_birthday, keyed on auth.uid() like member_update_profile).

-- ── Pre-flight ──────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
    v_missing TEXT[] := '{}';
    v_item TEXT;
BEGIN
    FOREACH v_item IN ARRAY ARRAY['app_events.processed', 'app_events.processed_at', 'app_events.event_type',
                                  'app_events.event_data', 'app_events.app_id', 'app_events.member_id',
                                  'app_members.user_id', 'app_members.deleted_at', 'customer_apps.app_type'] LOOP
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_schema = 'public' AND table_name = split_part(v_item, '.', 1)
                         AND column_name = split_part(v_item, '.', 2)) THEN
            v_missing := v_missing || v_item;
        END IF;
    END LOOP;
    IF array_length(v_missing, 1) > 0 THEN
        RAISE EXCEPTION 'pre-flight: missing columns %', v_missing;
    END IF;
    IF to_regprocedure('public.copy_automation_template(uuid, text, boolean)') IS NULL THEN
        RAISE EXCEPTION 'pre-flight: copy_automation_template is missing (20261130000004 first)';
    END IF;
    IF (SELECT count(DISTINCT template_key) FROM automation_definitions
        WHERE is_template AND organization_id IS NULL
          AND template_key IN ('win_back_30', 'welcome_message', 'tier_upgrade', 'birthday_reward')) <> 4 THEN
        RAISE EXCEPTION 'pre-flight: a system template is missing (win_back_30, welcome_message, tier_upgrade, birthday_reward)';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
       OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
        RAISE EXCEPTION 'pre-flight: pg_cron and pg_net are required';
    END IF;
END $$;

-- Rows an owner already switched on stay on; the post-flight checks this file switched none on.
DROP TABLE IF EXISTS round_d_on_before;
CREATE TEMP TABLE round_d_on_before AS
SELECT count(*)::INTEGER AS n FROM automation_definitions
WHERE template_key IN ('welcome_message', 'tier_upgrade', 'birthday_reward')
  AND organization_id IS NOT NULL AND app_id IS NOT NULL AND is_enabled;

-- ── 1. Old events: never sent late ──────────────────────────────────────────────────────────────
UPDATE app_events
SET processed = TRUE, processed_at = NOW()
WHERE event_type IN ('member_joined', 'tier_upgrade') AND processed IS NOT TRUE;

CREATE INDEX IF NOT EXISTS idx_app_events_automation_queue
    ON app_events (created_at)
    WHERE processed IS NOT TRUE AND event_type IN ('member_joined', 'tier_upgrade');

-- ── 2. Claim ────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.claim_automation_events(p_limit INTEGER DEFAULT 50)
RETURNS TABLE (
    id UUID,
    app_id UUID,
    organization_id UUID,
    member_id UUID,
    event_type TEXT,
    event_data JSONB,
    created_at TIMESTAMPTZ
)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
    WITH picked AS (
        SELECT e.id
        FROM app_events e
        WHERE e.processed IS NOT TRUE AND e.event_type IN ('member_joined', 'tier_upgrade')
        ORDER BY e.created_at
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)
        FOR UPDATE SKIP LOCKED
    ),
    claimed AS (
        UPDATE app_events e
        SET processed = TRUE, processed_at = NOW()
        FROM picked
        WHERE e.id = picked.id
        RETURNING e.id, e.app_id, e.member_id, e.event_type, e.event_data, e.created_at
    )
    SELECT c.id, c.app_id, ca.organization_id, c.member_id, c.event_type, c.event_data, c.created_at
    FROM claimed c
    LEFT JOIN customer_apps ca ON ca.id = c.app_id
    ORDER BY c.created_at;
$$;

REVOKE ALL ON FUNCTION public.claim_automation_events(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_automation_events(INTEGER) TO service_role;

-- ── 3. The drain job ────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'drain-automation-events';
END $$;

-- No call (and no function invocation) when nothing is waiting. No key, like the 9:00 job: the
-- engine's 'events' mode reads only the database.
SELECT cron.schedule(
    'drain-automation-events',
    '*/2 * * * *',
    $$
    SELECT net.http_post(
        url := 'https://vhpmmfhfwnpmavytoomd.supabase.co/functions/v1/automation-engine',
        headers := '{"Content-Type":"application/json"}'::jsonb,
        body := '{"type":"events"}'::jsonb,
        timeout_milliseconds := 60000
    ) AS request_id
    WHERE EXISTS (
        SELECT 1 FROM public.app_events
        WHERE processed IS NOT TRUE AND event_type IN ('member_joined', 'tier_upgrade')
    );
    $$
);

-- ── 4. Template copies ──────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.copy_automation_template(
    p_app_id UUID,
    p_template_key TEXT,
    p_enabled BOOLEAN
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_org UUID;
    v_id UUID;
BEGIN
    SELECT organization_id INTO v_org FROM customer_apps WHERE id = p_app_id AND deleted_at IS NULL;
    IF v_org IS NULL THEN
        RAISE EXCEPTION 'app not found' USING ERRCODE = 'P0002';
    END IF;

    SELECT id INTO v_id FROM automation_definitions
    WHERE app_id = p_app_id AND template_key = p_template_key AND organization_id = v_org;
    IF v_id IS NOT NULL THEN
        RETURN v_id;
    END IF;

    INSERT INTO automation_definitions (
        organization_id, app_id, name, description, category, template_key, is_template,
        trigger_type, trigger_event, trigger_condition, trigger_schedule,
        action_type, action_config, delay_minutes, max_frequency_days, daily_limit, cooldown_hours,
        ai_can_enable, ai_can_modify, ai_can_trigger, confidence_threshold,
        target_type, target_filter, sequence_key, sequence_step, is_enabled
    )
    SELECT
        v_org, p_app_id, t.name,
        -- The landing promises win-back at 14+ days; the template says 30.
        CASE WHEN t.template_key = 'win_back_30' THEN 'Special offer after 14+ days away' ELSE t.description END,
        t.category, t.template_key, FALSE,
        t.trigger_type, t.trigger_event,
        CASE WHEN t.template_key = 'win_back_30' THEN '{"days_since_visit": 14}'::jsonb ELSE t.trigger_condition END,
        t.trigger_schedule,
        t.action_type,
        -- The tier template says push; nothing sends push. Members get the email.
        CASE WHEN t.template_key = 'tier_upgrade' THEN t.action_config || '{"channel": "email"}'::jsonb ELSE t.action_config END,
        t.delay_minutes,
        -- One birthday a year, even if the job runs twice or the member edits the date.
        CASE WHEN t.template_key = 'birthday_reward' THEN 300 ELSE t.max_frequency_days END,
        t.daily_limit, t.cooldown_hours,
        t.ai_can_enable, t.ai_can_modify, t.ai_can_trigger, t.confidence_threshold,
        t.target_type, t.target_filter, t.sequence_key, t.sequence_step, COALESCE(p_enabled, FALSE)
    FROM automation_definitions t
    WHERE t.is_template = TRUE AND t.organization_id IS NULL AND t.template_key = p_template_key
    ORDER BY t.created_at
    LIMIT 1
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_id;

    IF v_id IS NULL THEN
        SELECT id INTO v_id FROM automation_definitions
        WHERE app_id = p_app_id AND template_key = p_template_key AND organization_id = v_org;
        IF v_id IS NULL THEN
            RAISE EXCEPTION 'no system template %', p_template_key USING ERRCODE = 'P0002';
        END IF;
    END IF;
    RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.copy_automation_template(UUID, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.copy_automation_template(UUID, TEXT, BOOLEAN) TO service_role;

-- Org copies made before today (none in prod on 2026-11-30; kept for any made before this runs).
UPDATE automation_definitions
SET action_config = action_config || '{"channel": "email"}'::jsonb, updated_at = NOW()
WHERE template_key = 'tier_upgrade' AND organization_id IS NOT NULL AND app_id IS NOT NULL
  AND action_config ->> 'channel' IS DISTINCT FROM 'email';
UPDATE automation_definitions
SET max_frequency_days = 300, updated_at = NOW()
WHERE template_key = 'birthday_reward' AND organization_id IS NOT NULL AND app_id IS NOT NULL
  AND (max_frequency_days IS NULL OR max_frequency_days < 300);

-- ── 5. Seeding ──────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.seed_new_app_automations()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_key TEXT;
BEGIN
    IF NEW.organization_id IS NOT NULL AND NEW.deleted_at IS NULL
       AND COALESCE(NEW.app_type, 'loyalty') = 'loyalty' THEN
        FOREACH v_key IN ARRAY ARRAY['win_back_30', 'welcome_message', 'tier_upgrade', 'birthday_reward'] LOOP
            BEGIN
                PERFORM copy_automation_template(NEW.id, v_key, TRUE);
            EXCEPTION WHEN OTHERS THEN
                -- Never block creating an app over its automations.
                RAISE WARNING 'seed_new_app_automations: app % not seeded with %: % (%)', NEW.id, v_key, SQLERRM, SQLSTATE;
            END;
        END LOOP;
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.seed_new_app_automations() FROM PUBLIC, anon, authenticated;

-- Existing loyalty apps: the three new rows, OFF.
SELECT copy_automation_template(ca.id, k.key, FALSE)
FROM customer_apps ca
CROSS JOIN (VALUES ('welcome_message'), ('tier_upgrade'), ('birthday_reward')) AS k(key)
WHERE ca.deleted_at IS NULL AND ca.organization_id IS NOT NULL
  AND COALESCE(ca.app_type, 'loyalty') = 'loyalty';

-- ── 6. Birthdays ────────────────────────────────────────────────────────────────────────────────
ALTER TABLE app_members
    ADD COLUMN IF NOT EXISTS birth_month SMALLINT,
    ADD COLUMN IF NOT EXISTS birth_day SMALLINT;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_members_birthday_valid'
                   AND conrelid = 'public.app_members'::regclass) THEN
        ALTER TABLE app_members ADD CONSTRAINT app_members_birthday_valid CHECK (
            (birth_month IS NULL AND birth_day IS NULL)
            OR (birth_month IS NOT NULL AND birth_day IS NOT NULL
                AND birth_month BETWEEN 1 AND 12 AND birth_day BETWEEN 1 AND
                CASE WHEN birth_month = 2 THEN 29
                     WHEN birth_month IN (4, 6, 9, 11) THEN 30
                     ELSE 31 END)
        );
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_app_members_birthday
    ON app_members (app_id, birth_month, birth_day)
    WHERE birth_month IS NOT NULL AND deleted_at IS NULL;

-- The member's own birthday, from their session. Month and day only; both NULL clears it.
CREATE OR REPLACE FUNCTION public.member_set_birthday(p_app_id UUID, p_month INTEGER, p_day INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_member_id UUID;
    v_max_day INTEGER;
BEGIN
    SELECT m.id INTO v_member_id
    FROM app_members m
    WHERE m.app_id = p_app_id AND m.user_id = auth.uid() AND m.deleted_at IS NULL
      AND auth.uid() IS NOT NULL
    FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error_message', 'Join this program first.');
    END IF;

    IF p_month IS NULL AND p_day IS NULL THEN
        UPDATE app_members SET birth_month = NULL, birth_day = NULL, updated_at = NOW() WHERE id = v_member_id;
        RETURN jsonb_build_object('success', true, 'month', NULL, 'day', NULL);
    END IF;

    -- (Not a CASE inside the IF: PL/pgSQL ends an IF condition at the first THEN.)
    v_max_day := CASE WHEN p_month = 2 THEN 29 WHEN p_month IN (4, 6, 9, 11) THEN 30 ELSE 31 END;
    IF p_month IS NULL OR p_day IS NULL OR p_month NOT BETWEEN 1 AND 12 OR p_day < 1 OR p_day > v_max_day THEN
        RETURN jsonb_build_object('success', false, 'error_message', 'That date does not look right.');
    END IF;

    UPDATE app_members SET birth_month = p_month, birth_day = p_day, updated_at = NOW() WHERE id = v_member_id;
    RETURN jsonb_build_object('success', true, 'month', p_month, 'day', p_day);
END;
$$;

CREATE OR REPLACE FUNCTION public.member_get_birthday(p_app_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT jsonb_build_object('month', m.birth_month, 'day', m.birth_day)
    FROM app_members m
    WHERE m.app_id = p_app_id AND m.user_id = auth.uid() AND m.deleted_at IS NULL
      AND auth.uid() IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION public.member_set_birthday(UUID, INTEGER, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.member_get_birthday(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.member_set_birthday(UUID, INTEGER, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.member_get_birthday(UUID) TO authenticated, service_role;

-- ── Post-flight ─────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
    v_apps INTEGER;
    v_rows INTEGER;
    v_on INTEGER;
    v_on_before INTEGER;
BEGIN
    SELECT count(*) INTO v_apps FROM customer_apps
    WHERE deleted_at IS NULL AND organization_id IS NOT NULL AND COALESCE(app_type, 'loyalty') = 'loyalty';
    SELECT count(*), count(*) FILTER (WHERE r.is_enabled) INTO v_rows, v_on
    FROM automation_definitions r JOIN customer_apps ca ON ca.id = r.app_id
    WHERE r.template_key IN ('welcome_message', 'tier_upgrade', 'birthday_reward')
      AND r.organization_id IS NOT NULL
      AND ca.deleted_at IS NULL AND COALESCE(ca.app_type, 'loyalty') = 'loyalty';
    SELECT n INTO v_on_before FROM round_d_on_before;
    IF v_rows <> v_apps * 3 THEN
        RAISE EXCEPTION 'post-flight: % loyalty apps but % welcome/tier/birthday rows', v_apps, v_rows;
    END IF;
    IF v_on > v_on_before THEN
        RAISE EXCEPTION 'post-flight: % welcome/tier/birthday rows were switched ON (existing apps must get them OFF)', v_on - v_on_before;
    END IF;
    IF EXISTS (SELECT 1 FROM automation_definitions
               WHERE template_key = 'tier_upgrade' AND organization_id IS NOT NULL
                 AND action_config ->> 'channel' IS DISTINCT FROM 'email')
       OR EXISTS (SELECT 1 FROM automation_definitions
                  WHERE template_key = 'birthday_reward' AND organization_id IS NOT NULL
                    AND max_frequency_days IS DISTINCT FROM 300) THEN
        RAISE EXCEPTION 'post-flight: a tier copy is not email or a birthday copy can repeat';
    END IF;
    IF EXISTS (SELECT 1 FROM app_events WHERE processed IS NOT TRUE
               AND event_type IN ('member_joined', 'tier_upgrade') AND created_at < NOW() - interval '1 minute') THEN
        RAISE EXCEPTION 'post-flight: an old member/tier event is still unprocessed';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'drain-automation-events' AND command ILIKE '%"type":"events"%') THEN
        RAISE EXCEPTION 'post-flight: the drain job is not scheduled';
    END IF;
    IF has_function_privilege('anon', 'public.claim_automation_events(integer)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.claim_automation_events(integer)', 'EXECUTE')
       OR NOT has_function_privilege('service_role', 'public.claim_automation_events(integer)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.member_set_birthday(uuid, integer, integer)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.member_get_birthday(uuid)', 'EXECUTE')
       OR NOT has_function_privilege('authenticated', 'public.member_set_birthday(uuid, integer, integer)', 'EXECUTE')
       OR NOT has_function_privilege('authenticated', 'public.member_get_birthday(uuid)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.copy_automation_template(uuid, text, boolean)', 'EXECUTE') THEN
        RAISE EXCEPTION 'post-flight: grants are wrong';
    END IF;
    RAISE NOTICE 'post-flight: % loyalty apps, % welcome/tier/birthday rows (% on, as before), drain job on', v_apps, v_rows, v_on;
END $$;

DROP TABLE IF EXISTS round_d_on_before;
