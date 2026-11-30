-- One set of plan limits (plan smooth-pondering-quill, Round A, 2026-11-30).
--
-- Before: the quota functions (20260208000018) counted Starter 2,000 / Growth 10,000 / Scale 50,000
-- emails and 100 / 500 / 2,000 SMS, while the pricing page, the upgrade page and app/plan-limits.js
-- promise 1,000 / 5,000 / 15,000 and 100 / 300 / 750. And `limit_reached := new_count >= limit`
-- refused the LAST message of every allowance (a 1,000-email plan sent 999).
--
-- Now: one helper, plan_messaging_limits(org), holds the numbers; increment_email_usage,
-- increment_sms_usage and get_messaging_usage all read it, and an allowance's last message sends
-- (`new_count > limit`). Same signatures and return types, so callers (message-sender,
-- stripe-webhook) are unchanged. The numbers must match supabase/functions/_shared/plan-limits.ts
-- and app/plan-limits.js: tests/plan-limits-agree.test.js parses this file and fails on a mismatch.
--
-- Also adds usage_tracking's purchased-credit columns, missing in prod (see below).
--
-- Legacy Pro / Max subscribers and an unknown subscription tier read as the browser reads them
-- (an unknown tier = legacy Pro), where they used to get 0.

-- ── Pre-flight: the three functions exist with the signatures this file replaces ───────────────
DO $$
BEGIN
    IF to_regprocedure('public.increment_email_usage(uuid, integer)') IS NULL
       OR to_regprocedure('public.increment_sms_usage(uuid, integer)') IS NULL
       OR to_regprocedure('public.get_messaging_usage(uuid)') IS NULL
       OR to_regprocedure('public.get_current_usage(uuid)') IS NULL THEN
        RAISE EXCEPTION 'plan_limits_one_set: a quota function is missing or has another signature';
    END IF;
END $$;

-- ── The live table predates 20260208000018 ───────────────────────────────────────────────────
-- Found 2026-11-30: prod's usage_tracking was created by an earlier migration, so 0018's
-- CREATE TABLE IF NOT EXISTS was skipped and the table has no purchased-credit columns. Every
-- increment_*_usage call therefore failed ("record has no field email_credits_purchased"),
-- message-sender's quota check failed OPEN (no quota was ever applied), and add_messaging_credits
-- (stripe-webhook, after a bundle purchase) failed, so a bought bundle added nothing.
ALTER TABLE public.usage_tracking
    ADD COLUMN IF NOT EXISTS email_credits_purchased INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS sms_credits_purchased INTEGER NOT NULL DEFAULT 0;

-- ── The numbers ─────────────────────────────────────────────────────────────────────────────────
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
        email_limit := 0;
        sms_limit := 0;
    END IF;

    RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.plan_messaging_limits(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.plan_messaging_limits(UUID) FROM anon;
REVOKE ALL ON FUNCTION public.plan_messaging_limits(UUID) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.plan_messaging_limits(UUID) TO service_role;

-- ── Increment email usage ──────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.increment_email_usage(
    p_organization_id UUID,
    p_count INTEGER DEFAULT 1
)
RETURNS TABLE(
    new_count INTEGER,
    limit_reached BOOLEAN,
    monthly_limit INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_usage usage_tracking;
    v_limit INTEGER;
BEGIN
    v_usage := get_current_usage(p_organization_id);
    SELECT l.email_limit INTO v_limit FROM plan_messaging_limits(p_organization_id) l;

    UPDATE usage_tracking
    SET emails_sent = emails_sent + p_count,
        updated_at = NOW()
    WHERE id = v_usage.id
    RETURNING emails_sent INTO new_count;

    monthly_limit := COALESCE(v_limit, 0) + v_usage.email_credits_purchased;
    limit_reached := new_count > monthly_limit;

    RETURN NEXT;
END;
$$;

-- ── Increment SMS usage ────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.increment_sms_usage(
    p_organization_id UUID,
    p_count INTEGER DEFAULT 1
)
RETURNS TABLE(
    new_count INTEGER,
    limit_reached BOOLEAN,
    monthly_limit INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_usage usage_tracking;
    v_limit INTEGER;
BEGIN
    v_usage := get_current_usage(p_organization_id);
    SELECT l.sms_limit INTO v_limit FROM plan_messaging_limits(p_organization_id) l;

    UPDATE usage_tracking
    SET sms_sent = sms_sent + p_count,
        updated_at = NOW()
    WHERE id = v_usage.id
    RETURNING sms_sent INTO new_count;

    monthly_limit := COALESCE(v_limit, 0) + v_usage.sms_credits_purchased;
    limit_reached := new_count > monthly_limit;

    RETURN NEXT;
END;
$$;

-- ── Usage summary ──────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_messaging_usage(p_organization_id UUID)
RETURNS TABLE(
    emails_sent INTEGER,
    emails_limit INTEGER,
    emails_remaining INTEGER,
    sms_sent INTEGER,
    sms_limit INTEGER,
    sms_remaining INTEGER,
    period_start DATE,
    period_end DATE
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_usage usage_tracking;
    v_email_limit INTEGER;
    v_sms_limit INTEGER;
BEGIN
    v_usage := get_current_usage(p_organization_id);
    SELECT l.email_limit, l.sms_limit INTO v_email_limit, v_sms_limit
    FROM plan_messaging_limits(p_organization_id) l;

    v_email_limit := COALESCE(v_email_limit, 0) + v_usage.email_credits_purchased;
    v_sms_limit := COALESCE(v_sms_limit, 0) + v_usage.sms_credits_purchased;

    emails_sent := v_usage.emails_sent;
    emails_limit := v_email_limit;
    emails_remaining := GREATEST(0, v_email_limit - v_usage.emails_sent);
    sms_sent := v_usage.sms_sent;
    sms_limit := v_sms_limit;
    sms_remaining := GREATEST(0, v_sms_limit - v_usage.sms_sent);
    period_start := v_usage.period_start;
    period_end := v_usage.period_end;

    RETURN NEXT;
END;
$$;

-- The increment functions stay service_role only (20261125000002). CREATE OR REPLACE keeps grants;
-- this re-asserts them in case that migration's loop missed an overload.
REVOKE ALL ON FUNCTION public.increment_email_usage(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.increment_sms_usage(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_email_usage(UUID, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.increment_sms_usage(UUID, INTEGER) TO service_role;

-- ── Post-flight: the functions read the helper ─────────────────────────────────────────────────
DO $$
BEGIN
    IF position('plan_messaging_limits' IN pg_get_functiondef('public.increment_email_usage(uuid, integer)'::regprocedure)) = 0
       OR position('plan_messaging_limits' IN pg_get_functiondef('public.increment_sms_usage(uuid, integer)'::regprocedure)) = 0
       OR position('plan_messaging_limits' IN pg_get_functiondef('public.get_messaging_usage(uuid)'::regprocedure)) = 0 THEN
        RAISE EXCEPTION 'plan_limits_one_set: a quota function does not read plan_messaging_limits';
    END IF;
END $$;
