-- Path to 10, Round B part 2 (plan smooth-pondering-quill, 2026-11-30): automations really run.
--
-- Found 2026-11-30 (cron.job_run_details, net._http_response, a direct probe): automation-engine had
-- never executed anything. Its 9:00 job sent 'Bearer ' || current_setting('supabase.service_role_key')
-- and that setting is not set, so the gateway (verify_jwt) refused it. Nothing ran message-sender's
-- queue either, so a queued message was never sent. Jay approved (2026-11-30) deploying the engine
-- with verify_jwt = false and its own caller check (_shared/automation-rules.ts), and:
--
-- 1. Cancel what is left in the queue from before today: the March demo seed (one batch, segment
--    'all', still 'scheduled'), which would otherwise go to every member of its app on the first run.
-- 2. The engine's daily job without a key (the clock modes read only the database).
-- 3. A queue job: message-sender sends what is due every 5 minutes (3 batches per call).
-- 4. Every NEW loyalty app gets Win-Back (14+ days, email, the 50-point offer) switched ON (D3).
--    Existing loyalty apps get the same row switched OFF, ready to turn on (no surprise messages).
--    Streak and milestone bonuses need no row: check_in already pays them at every visit.
--    Birthday and tier messages are not seeded: no birthday is collected, and member events can't
--    reach the engine yet (Jay dropped those two "Auto-Enabled" badges on the landing).

-- ── Pre-flight ──────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
    v_stale INTEGER;
BEGIN
    IF to_regprocedure('public.copy_automation_template(uuid, text, boolean)') IS NULL THEN
        RAISE EXCEPTION 'pre-flight: copy_automation_template is missing (20261130000002 first)';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM automation_definitions
                   WHERE is_template AND organization_id IS NULL AND template_key = 'win_back_30') THEN
        RAISE EXCEPTION 'pre-flight: system template win_back_30 is missing';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
       OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
        RAISE EXCEPTION 'pre-flight: pg_cron and pg_net are required';
    END IF;
    SELECT count(*) INTO v_stale FROM app_message_batches
    WHERE status IN ('scheduled', 'sending') AND created_at < '2026-11-30T00:00:00Z';
    IF v_stale > 5 THEN
        RAISE EXCEPTION 'pre-flight: % stale queued batches (expected the 1 demo seed): look first', v_stale;
    END IF;
    RAISE NOTICE 'pre-flight: % stale queued batch(es) will be cancelled', v_stale;
END $$;

-- ── 1. Stale queue ──────────────────────────────────────────────────────────────────────────────
UPDATE app_message_batches
SET status = 'cancelled', updated_at = NOW()
WHERE status IN ('scheduled', 'sending') AND created_at < '2026-11-30T00:00:00Z';

-- ── 2 + 3. Jobs ─────────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('process-scheduled-automations', 'process-message-queue');
END $$;

SELECT cron.schedule(
    'process-scheduled-automations',
    '0 9 * * *',
    $$
    SELECT net.http_post(
        url := 'https://vhpmmfhfwnpmavytoomd.supabase.co/functions/v1/automation-engine',
        headers := '{"Content-Type":"application/json"}'::jsonb,
        body := '{"type":"cron"}'::jsonb,
        timeout_milliseconds := 60000
    ) AS request_id;
    $$
);

SELECT cron.schedule(
    'process-message-queue',
    '*/5 * * * *',
    $$
    SELECT net.http_post(
        url := 'https://vhpmmfhfwnpmavytoomd.supabase.co/functions/v1/message-sender',
        headers := '{"Content-Type":"application/json"}'::jsonb,
        body := '{"mode":"process_queue"}'::jsonb,
        timeout_milliseconds := 60000
    ) AS request_id;
    $$
);

-- ── 4. Win-Back for every loyalty app ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.seed_new_app_automations()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NEW.organization_id IS NOT NULL AND NEW.deleted_at IS NULL
       AND COALESCE(NEW.app_type, 'loyalty') = 'loyalty' THEN
        BEGIN
            PERFORM copy_automation_template(NEW.id, 'win_back_30', TRUE);
        EXCEPTION WHEN OTHERS THEN
            -- Never block creating an app over its automations.
            RAISE WARNING 'seed_new_app_automations: app % not seeded: % (%)', NEW.id, SQLERRM, SQLSTATE;
        END;
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.seed_new_app_automations() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS customer_apps_seed_automations ON customer_apps;
CREATE TRIGGER customer_apps_seed_automations
    AFTER INSERT ON customer_apps
    FOR EACH ROW EXECUTE FUNCTION public.seed_new_app_automations();

-- Existing loyalty apps: the row, OFF.
SELECT copy_automation_template(ca.id, 'win_back_30', FALSE)
FROM customer_apps ca
WHERE ca.deleted_at IS NULL AND ca.organization_id IS NOT NULL
  AND COALESCE(ca.app_type, 'loyalty') = 'loyalty';

-- ── Post-flight ─────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
    v_apps INTEGER;
    v_rows INTEGER;
    v_on INTEGER;
BEGIN
    SELECT count(*) INTO v_apps FROM customer_apps
    WHERE deleted_at IS NULL AND organization_id IS NOT NULL AND COALESCE(app_type, 'loyalty') = 'loyalty';
    SELECT count(*), count(*) FILTER (WHERE is_enabled) INTO v_rows, v_on FROM automation_definitions
    WHERE template_key = 'win_back_30' AND organization_id IS NOT NULL AND app_id IS NOT NULL;
    IF v_rows <> v_apps THEN
        RAISE EXCEPTION 'post-flight: % loyalty apps but % win-back rows', v_apps, v_rows;
    END IF;
    IF v_on <> 0 THEN
        RAISE EXCEPTION 'post-flight: % existing apps were switched ON (must be OFF)', v_on;
    END IF;
    IF EXISTS (SELECT 1 FROM app_message_batches WHERE status IN ('scheduled', 'sending') AND created_at < '2026-11-30T00:00:00Z') THEN
        RAISE EXCEPTION 'post-flight: a stale batch is still queued';
    END IF;
    IF (SELECT count(*) FROM cron.job WHERE jobname IN ('process-scheduled-automations', 'process-message-queue')) <> 2 THEN
        RAISE EXCEPTION 'post-flight: the two jobs are not scheduled';
    END IF;
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'process-scheduled-automations' AND command ILIKE '%service_role_key%') THEN
        RAISE EXCEPTION 'post-flight: the engine job still sends the unset key';
    END IF;
    RAISE NOTICE 'post-flight: % loyalty apps, % win-back rows, all off', v_apps, v_rows;
END $$;
