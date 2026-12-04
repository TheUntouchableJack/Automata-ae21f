-- Sign-up alert and owner welcome email actually send (2026-12-04)
--
-- Plan lexical-churning-cat. Found 2026-12-04: no new owner has ever been logged getting the welcome
-- email (self_growth_log: 0 'welcome' rows across the 4 real owner sign-ups since October), and Jay
-- gets no "[Royalty] New signup" alert. handle_new_user() built both webhook URLs from
-- current_setting('supabase.url') and sent current_setting('supabase.service_role_key'): unset in
-- prod (see 20261130000005), inside EXCEPTION blocks, so both failed without a trace.
--
-- Now:
--   1. handle_new_user(): body = 20261122000006's with ONLY its two webhook blocks changed: the
--      project URL written out (as 20261130000005's drain job) and no key.
--        - signup-notify (verify_jwt = false) trusts only user_id: an auth user created in the last
--          10 minutes. It emails jay@24hour.design at sign-up, confirmed or not.
--        - The owner welcome leaves the INSERT (only an owner created already confirmed gets it there).
--      🔴 Replaced ONLY if the live body is 20261122000006's (md5 below); otherwise this aborts and
--      prints the live body.
--   2. send_owner_welcome_on_confirm() on auth.users, AFTER UPDATE OF email_confirmed_at, when it goes
--      from NULL to a value, owners only: smb-lifecycle-email 'welcome' with just the user_id. That
--      function checks the user was confirmed in the last 10 minutes and never got a welcome, and
--      reads the address and name from Auth. Best-effort: a failure is logged and never blocks the
--      confirmation.

-- ===== pre-flight =====
DO $$
DECLARE
    v_live TEXT;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                   WHERE n.nspname = 'net' AND p.proname = 'http_post') THEN
        RAISE EXCEPTION 'pre-flight: net.http_post (pg_net) is missing.';
    END IF;
    SELECT p.prosrc INTO v_live FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'handle_new_user' AND p.pronargs = 0;
    IF v_live IS NULL THEN
        RAISE EXCEPTION 'pre-flight: public.handle_new_user() is missing.';
    END IF;
    -- 20261122000006's body, or this file's (already applied: a re-run changes nothing).
    IF md5(v_live) NOT IN ('b4545b04fc91102b6871a5ac93c84e10', 'd312e2a62ed90b4e5050c0e365d59a22') THEN
        RAISE EXCEPTION 'pre-flight: live handle_new_user() is not 20261122000006 (md5 %, % chars). Not replacing it. Live body follows:%', md5(v_live), length(v_live), v_live;
    END IF;
    RAISE NOTICE 'pre-flight OK. supabase.url set: %, service_role_key set: %.',
        current_setting('supabase.url', true) IS NOT NULL AND current_setting('supabase.url', true) <> '',
        current_setting('supabase.service_role_key', true) IS NOT NULL AND current_setting('supabase.service_role_key', true) <> '';
END $$;


-- ===== 1. handle_new_user: the two webhooks =====

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    new_org_id UUID;
    user_first_name TEXT;
    user_last_name TEXT;
    org_name TEXT;
    org_slug TEXT;
BEGIN
    user_first_name := NEW.raw_user_meta_data->>'first_name';
    user_last_name := NEW.raw_user_meta_data->>'last_name';

    -- App members are customers of a white-label app, NOT Royalty customers.
    -- No organization, no ownership, no SMB onboarding, no admin notification.
    -- The profiles row is still required: venue_media.uploaded_by_user_id
    -- references it, so member-posted content needs one to be attributable.
    -- Staff (20261122000006) sign up from an invitation (/app/accept-invite.html)
    -- and join the INVITING org through accept_org_invitation(): same treatment,
    -- no org of their own.
    IF COALESCE(NEW.raw_user_meta_data->>'user_type', 'owner') IN ('app_member', 'staff') THEN
        INSERT INTO public.profiles (id, email, first_name, last_name)
        VALUES (NEW.id, NEW.email, user_first_name, user_last_name)
        ON CONFLICT (id) DO NOTHING;

        RETURN NEW;
    END IF;

    -- ===== Business owner path (unchanged) =====

    -- Create profile
    INSERT INTO public.profiles (id, email, first_name, last_name)
    VALUES (NEW.id, NEW.email, user_first_name, user_last_name)
    ON CONFLICT (id) DO NOTHING;

    -- Create default organization
    org_name := COALESCE(user_first_name || '''s Organization', 'My Organization');
    org_slug := LOWER(REPLACE(NEW.email, '@', '-at-') || '-' || SUBSTRING(NEW.id::TEXT, 1, 8));

    INSERT INTO public.organizations (id, name, slug)
    VALUES (gen_random_uuid(), org_name, org_slug)
    RETURNING id INTO new_org_id;

    -- Add user as owner
    INSERT INTO public.organization_members (organization_id, user_id, role)
    VALUES (new_org_id, NEW.id, 'owner');

    -- Enroll in onboarding sequence (step 1 = welcome, webhook below)
    INSERT INTO public.smb_email_sequence_state (organization_id, sequence_key, current_step, last_sent_at)
    VALUES (new_org_id, 'onboarding', 1, NOW())
    ON CONFLICT (organization_id, sequence_key) DO NOTHING;

    -- Welcome email BEST-EFFORT, only for an owner created already confirmed. Everyone else gets it
    -- when they confirm (send_owner_welcome_on_confirm, 20261204000001): at INSERT the address is
    -- unconfirmed and the welcome's "Go to Your Dashboard" led to a login that refuses them.
    -- The URL is written out and no key is sent: smb-lifecycle-email checks the user itself.
    IF NEW.email_confirmed_at IS NOT NULL THEN
        BEGIN
            PERFORM net.http_post(
                url := 'https://vhpmmfhfwnpmavytoomd.supabase.co/functions/v1/smb-lifecycle-email',
                headers := '{"Content-Type": "application/json"}'::jsonb,
                body := jsonb_build_object('type', 'welcome', 'user_id', NEW.id::text)
            );
        EXCEPTION WHEN OTHERS THEN
            RAISE LOG 'handle_new_user welcome webhook failed (non-fatal): %', SQLERRM;
        END;
    END IF;

    -- Admin signup notification BEST-EFFORT (to jay@24hour.design). The URL is written out and no
    -- key is sent (20261204000001): signup-notify trusts only user_id, an auth user created in the
    -- last 10 minutes, and reads the rest from Auth.
    BEGIN
        PERFORM net.http_post(
            url := 'https://vhpmmfhfwnpmavytoomd.supabase.co/functions/v1/signup-notify',
            headers := '{"Content-Type": "application/json"}'::jsonb,
            body := jsonb_build_object(
                'user_id', NEW.id::text,
                'org_name', org_name,
                'org_slug', org_slug
            )
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE LOG 'handle_new_user signup-notify webhook failed (non-fatal): %', SQLERRM;
    END;

    RETURN NEW;
END;
$$;


-- ===== 2. The owner welcome, on confirmation =====

CREATE OR REPLACE FUNCTION public.send_owner_welcome_on_confirm()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    -- Owners only: app members and staff get no org and no SMB welcome (as in handle_new_user).
    IF COALESCE(NEW.raw_user_meta_data->>'user_type', 'owner') IN ('app_member', 'staff') THEN
        RETURN NEW;
    END IF;
    BEGIN
        PERFORM net.http_post(
            url := 'https://vhpmmfhfwnpmavytoomd.supabase.co/functions/v1/smb-lifecycle-email',
            headers := '{"Content-Type": "application/json"}'::jsonb,
            body := jsonb_build_object('type', 'welcome', 'user_id', NEW.id::text)
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE LOG 'send_owner_welcome_on_confirm webhook failed (non-fatal): %', SQLERRM;
    END;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.send_owner_welcome_on_confirm() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_email_confirmed ON auth.users;
CREATE TRIGGER on_auth_user_email_confirmed
    AFTER UPDATE OF email_confirmed_at ON auth.users
    FOR EACH ROW
    WHEN (OLD.email_confirmed_at IS NULL AND NEW.email_confirmed_at IS NOT NULL)
    EXECUTE FUNCTION public.send_owner_welcome_on_confirm();


-- ===== post-flight =====
DO $$
BEGIN
    IF (SELECT md5(p.prosrc) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'handle_new_user' AND p.pronargs = 0) <> 'd312e2a62ed90b4e5050c0e365d59a22' THEN
        RAISE EXCEPTION 'post-flight: handle_new_user() is not this file''s body.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE n.nspname = 'auth' AND c.relname = 'users' AND t.tgname = 'on_auth_user_created' AND t.tgenabled <> 'D') THEN
        RAISE EXCEPTION 'post-flight: the sign-up trigger on_auth_user_created is missing or disabled.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE n.nspname = 'auth' AND c.relname = 'users' AND t.tgname = 'on_auth_user_email_confirmed' AND t.tgenabled <> 'D') THEN
        RAISE EXCEPTION 'post-flight: on_auth_user_email_confirmed is missing or disabled.';
    END IF;
    IF has_function_privilege('anon', 'public.send_owner_welcome_on_confirm()', 'execute')
       OR has_function_privilege('authenticated', 'public.send_owner_welcome_on_confirm()', 'execute') THEN
        RAISE EXCEPTION 'post-flight: send_owner_welcome_on_confirm() is executable by a browser role.';
    END IF;
    RAISE NOTICE 'post-flight OK: handle_new_user md5 d312e2a62ed90b4e5050c0e365d59a22, both auth.users triggers enabled.';
END $$;
