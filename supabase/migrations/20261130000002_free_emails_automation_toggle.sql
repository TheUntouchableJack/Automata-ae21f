-- Path to 10, Round B part 1 (plan smooth-pondering-quill, 2026-11-30).
--
-- 1. Free gets a taste that sends (D2): 50 emails a month, no SMS. plan_messaging_limits() is the one
--    place the quota functions read (20261130000001); the same 50 is in _shared/plan-limits.ts,
--    app/plan-limits.js and the pricing/upgrade pages (tests/plan-limits-agree parses this file).
-- 2. The Automations toggle saves. Before: the page updated the SYSTEM template row (organization_id
--    NULL), which RLS refuses silently (0 rows, no error), so the switch flipped and nothing was saved.
--    And the "manage" policy would have let any org member write any column of an org row, point
--    amounts included. Now the page calls set_app_automation(app, template_key, on): owner or admin
--    of the app's org only; the org's own row is created from the system template (its config comes
--    from the template, never from the browser) and only is_enabled changes.
--    copy_automation_template() is the one copy routine; Round B's seeding uses it too.

-- ── Pre-flight ──────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
    IF to_regprocedure('public.plan_messaging_limits(uuid)') IS NULL THEN
        RAISE EXCEPTION 'pre-flight: plan_messaging_limits(uuid) is missing (20261130000001 first)';
    END IF;
    -- The unique index below needs no duplicate org copies of a template per app.
    IF EXISTS (
        SELECT 1 FROM automation_definitions
        WHERE organization_id IS NOT NULL AND app_id IS NOT NULL AND template_key IS NOT NULL
        GROUP BY app_id, template_key HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'pre-flight: duplicate org automation rows per (app, template_key)';
    END IF;
END $$;

-- ── 1. Free: 50 emails ──────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.plan_messaging_limits(p_organization_id UUID)
RETURNS TABLE(email_limit INTEGER, sms_limit INTEGER)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_org RECORD;
BEGIN
    SELECT plan_type, subscription_tier, appsumo_tier, has_royalty_pro
    INTO v_org
    FROM organizations
    WHERE id = p_organization_id;

    IF v_org.plan_type = 'subscription' THEN
        email_limit := CASE v_org.subscription_tier
            WHEN 'starter' THEN 1000
            WHEN 'growth' THEN 5000
            WHEN 'scale' THEN 15000
            WHEN 'max' THEN 50000
            ELSE 10000  -- legacy 'pro', and any unknown tier (the browser reads it as Pro)
        END;
        sms_limit := CASE v_org.subscription_tier
            WHEN 'starter' THEN 100
            WHEN 'growth' THEN 300
            WHEN 'scale' THEN 750
            WHEN 'max' THEN 2000
            ELSE 500
        END;
    ELSIF v_org.plan_type = 'appsumo_lifetime' THEN
        email_limit := CASE v_org.appsumo_tier
            WHEN 2 THEN 2000
            WHEN 3 THEN 5000
            ELSE 500
        END;
        sms_limit := 0;
        IF v_org.has_royalty_pro THEN
            email_limit := email_limit + 10000;
            sms_limit := 500;
        END IF;
    ELSE
        -- Free
        email_limit := 50;
        sms_limit := 0;
    END IF;

    RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.plan_messaging_limits(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.plan_messaging_limits(UUID) TO service_role;

-- ── 2. One org copy of a template per app ───────────────────────────────────────────────────────
CREATE UNIQUE INDEX IF NOT EXISTS automation_definitions_one_copy_per_app
    ON automation_definitions (app_id, template_key)
    WHERE organization_id IS NOT NULL AND app_id IS NOT NULL AND template_key IS NOT NULL;

-- The org's own copy of a system template for one app; created from the template if missing.
-- Returns the row id. Never changes an existing copy's is_enabled (callers do that).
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
        v_org, p_app_id, t.name, t.description, t.category, t.template_key, FALSE,
        t.trigger_type, t.trigger_event,
        -- The landing promises win-back at 14+ days; the template says 30.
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
        -- A concurrent insert won the unique index, or there is no such template.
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

-- The Automations page's switch. Owner or admin of the app's org (a "view as" admin too: they act
-- for the org on purpose). Returns {id, is_enabled}.
CREATE OR REPLACE FUNCTION public.set_app_automation(
    p_app_id UUID,
    p_template_key TEXT,
    p_enabled BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_org UUID;
    v_id UUID;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
    END IF;
    SELECT organization_id INTO v_org FROM customer_apps WHERE id = p_app_id AND deleted_at IS NULL;
    IF v_org IS NULL OR NOT EXISTS (
        SELECT 1 FROM organization_members
        WHERE organization_id = v_org AND user_id = auth.uid() AND role IN ('owner', 'admin')
    ) THEN
        RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
    END IF;
    IF p_enabled IS NULL THEN
        RAISE EXCEPTION 'p_enabled is required' USING ERRCODE = '22004';
    END IF;

    v_id := copy_automation_template(p_app_id, p_template_key, p_enabled);
    UPDATE automation_definitions SET is_enabled = p_enabled, updated_at = NOW() WHERE id = v_id;
    RETURN jsonb_build_object('id', v_id, 'is_enabled', p_enabled);
END;
$$;

REVOKE ALL ON FUNCTION public.set_app_automation(UUID, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_app_automation(UUID, TEXT, BOOLEAN) TO authenticated, service_role;

-- ── Post-flight ─────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
    IF has_function_privilege('anon', 'public.set_app_automation(uuid, text, boolean)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.copy_automation_template(uuid, text, boolean)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.copy_automation_template(uuid, text, boolean)', 'EXECUTE') THEN
        RAISE EXCEPTION 'post-flight: grants are wrong';
    END IF;
END $$;
