-- Path to 10, Round C (plan smooth-pondering-quill, 2026-11-30): make upgrading feel obvious.
--
-- 1. royal_week_summary(org): what Royal did in the last 7 days. Messages that went out from the
--    org's automations, bonus points given automatically (check-in streak and milestone bonuses, and
--    the points a win-back promises), and customers who came back within 30 days of an automation
--    message. (member_visit_attribution is not in prod's schema, so "came back" is computed here.)
-- 2. get_upgrade_signals(org): the owner's own numbers for every upgrade point (dashboard card,
--    upgrade page header, customer-cap warning): regulars not seen in 21 days, the customer cap, this
--    month's emails, sends the plan's quota stopped, whether Win-Back is on, and the week above.
--    Members of the org only (NULL for anyone else), like org_member_usage.
-- 3. The weekly owner digest: only orgs with an automation switched ON for an app (Round B gave every
--    loyalty app a Win-Back row, mostly off: those owners would have got an empty report every
--    Monday), and the digest carries the week's lines (_shared/owner-digest.ts prints them).
-- 4. Win-Back's org copies run at 14 days (Round B) but still described "30+ days": fixed, and the
--    copy routine writes the right description from now on.

-- ── Pre-flight ──────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
    IF to_regprocedure('public.check_member_limit(uuid)') IS NULL
       OR to_regprocedure('public.plan_messaging_limits(uuid)') IS NULL
       OR to_regprocedure('public.copy_automation_template(uuid, text, boolean)') IS NULL
       OR to_regprocedure('public.generate_weekly_digest(uuid)') IS NULL THEN
        RAISE EXCEPTION 'pre-flight: a function this migration builds on is missing';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'generate-weekly-digests') THEN
        RAISE EXCEPTION 'pre-flight: the generate-weekly-digests job is missing';
    END IF;
END $$;

-- ── 1. The week ─────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.royal_week_summary(p_org_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    WITH apps AS (
        SELECT id FROM customer_apps WHERE organization_id = p_org_id AND deleted_at IS NULL
    ),
    sent AS (
        SELECT r.member_id, r.sent_at
        FROM message_recipients r
        JOIN app_message_batches b ON b.id = r.batch_id
        WHERE b.organization_id = p_org_id
          AND b.created_by = 'automation'
          AND r.status NOT IN ('failed', 'skipped')
          AND r.sent_at IS NOT NULL
    )
    SELECT jsonb_build_object(
        'messages_sent', (SELECT count(*) FROM sent WHERE sent_at >= now() - interval '7 days'),
        'bonus_points', COALESCE((
            SELECT sum(COALESCE(v.streak_bonus, 0) + COALESCE(v.milestone_bonus, 0))
            FROM member_visits v
            WHERE v.app_id IN (SELECT id FROM apps) AND v.visited_at >= now() - interval '7 days'
        ), 0) + COALESCE((
            SELECT sum(pt.points_change)
            FROM points_transactions pt
            WHERE pt.app_id IN (SELECT id FROM apps)
              AND pt.metadata ->> 'source' = 'automation'
              AND pt.points_change > 0
              AND pt.created_at >= now() - interval '7 days'
        ), 0),
        'came_back', (
            SELECT count(DISTINCT v.member_id)
            FROM member_visits v
            WHERE v.app_id IN (SELECT id FROM apps)
              AND v.visited_at >= now() - interval '7 days'
              AND EXISTS (
                  SELECT 1 FROM sent s
                  WHERE s.member_id = v.member_id
                    AND s.sent_at < v.visited_at
                    AND s.sent_at >= v.visited_at - interval '30 days'
              )
        )
    );
$$;

REVOKE ALL ON FUNCTION public.royal_week_summary(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.royal_week_summary(UUID) TO service_role;

-- ── 2. The owner's numbers ──────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_upgrade_signals(p_org_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_plan TEXT;
    v_lapsed INTEGER;
    v_members JSONB;
    v_email_limit INTEGER;
    v_emails_used INTEGER;
    v_credits INTEGER;
    v_blocked INTEGER;
    v_winback BOOLEAN;
BEGIN
    IF v_uid IS NULL OR p_org_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM organization_members m WHERE m.organization_id = p_org_id AND m.user_id = v_uid
    ) THEN
        RETURN NULL;
    END IF;

    SELECT CASE WHEN o.plan_type = 'subscription' THEN COALESCE(o.subscription_tier, 'pro') ELSE COALESCE(o.plan_type, 'free') END
    INTO v_plan FROM organizations o WHERE o.id = p_org_id;

    SELECT count(*) INTO v_lapsed
    FROM app_members am
    JOIN customer_apps ca ON ca.id = am.app_id
    WHERE ca.organization_id = p_org_id AND ca.deleted_at IS NULL AND am.deleted_at IS NULL
      AND am.last_visit_at IS NOT NULL AND am.last_visit_at <= now() - interval '21 days';

    v_members := check_member_limit(p_org_id);

    SELECT l.email_limit INTO v_email_limit FROM plan_messaging_limits(p_org_id) l;
    SELECT COALESCE(u.emails_sent, 0), COALESCE(u.email_credits_purchased, 0) INTO v_emails_used, v_credits
    FROM usage_tracking u
    WHERE u.organization_id = p_org_id AND u.period_start = date_trunc('month', CURRENT_DATE)::date;

    SELECT count(*) INTO v_blocked
    FROM message_recipients r
    JOIN app_message_batches b ON b.id = r.batch_id
    WHERE b.organization_id = p_org_id
      AND r.status = 'skipped'
      AND r.error_message ILIKE 'Monthly % limit reached%'
      AND r.created_at >= now() - interval '30 days';

    SELECT bool_or(d.is_enabled) INTO v_winback
    FROM automation_definitions d
    JOIN customer_apps ca ON ca.id = d.app_id
    WHERE d.organization_id = p_org_id AND d.template_key = 'win_back_30' AND ca.deleted_at IS NULL;

    RETURN jsonb_build_object(
        'plan', v_plan,
        'lapsed_21d', v_lapsed,
        'members', jsonb_build_object('current', v_members -> 'current', 'limit', v_members -> 'limit'),
        'emails', jsonb_build_object('used', COALESCE(v_emails_used, 0), 'limit', COALESCE(v_email_limit, 0) + COALESCE(v_credits, 0)),
        'quota_blocked_30d', v_blocked,
        'winback_on', v_winback,
        'week', royal_week_summary(p_org_id)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_upgrade_signals(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_upgrade_signals(UUID) TO authenticated, service_role;

-- ── 3. The Monday digest ────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'generate-weekly-digests';
END $$;

SELECT cron.schedule(
    'generate-weekly-digests',
    '0 8 * * 1',
    $$
    WITH orgs_with_automations AS (
        SELECT DISTINCT ad.organization_id
        FROM automation_definitions ad
        WHERE ad.is_archived = FALSE AND ad.is_enabled = TRUE
          AND ad.organization_id IS NOT NULL AND ad.app_id IS NOT NULL
    ),
    generated_digests AS (
        SELECT oa.organization_id,
               generate_weekly_digest(oa.organization_id)
                   || jsonb_build_object('week', royal_week_summary(oa.organization_id)) AS digest_data
        FROM orgs_with_automations oa
    )
    INSERT INTO ai_action_queue (
        organization_id, action_type, action_payload, reasoning, confidence, status, scheduled_for, expires_at
    )
    SELECT
        gd.organization_id,
        'send_weekly_digest',
        jsonb_build_object(
            'week_start', gd.digest_data->>'week_start',
            'week_end', gd.digest_data->>'week_end',
            'digest_data', gd.digest_data
        ),
        'Weekly automation performance digest',
        0.95,
        'approved',
        NOW(),
        NOW() + INTERVAL '1 day'
    FROM generated_digests gd
    WHERE (gd.digest_data->>'total_automations')::INTEGER > 0;
    $$
);

-- ── 4. Win-Back's description ───────────────────────────────────────────────────────────────────
UPDATE automation_definitions
SET description = 'Special offer after 14+ days away', updated_at = NOW()
WHERE template_key = 'win_back_30' AND organization_id IS NOT NULL AND app_id IS NOT NULL
  AND trigger_condition ->> 'days_since_visit' = '14';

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
        t.action_type, t.action_config, t.delay_minutes, t.max_frequency_days, t.daily_limit, t.cooldown_hours,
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

-- ── Post-flight ─────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
    IF has_function_privilege('anon', 'public.get_upgrade_signals(uuid)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.royal_week_summary(uuid)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.royal_week_summary(uuid)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.copy_automation_template(uuid, text, boolean)', 'EXECUTE') THEN
        RAISE EXCEPTION 'post-flight: grants are wrong';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'generate-weekly-digests' AND command ILIKE '%is_enabled = TRUE%') THEN
        RAISE EXCEPTION 'post-flight: the digest job does not filter on enabled automations';
    END IF;
END $$;
