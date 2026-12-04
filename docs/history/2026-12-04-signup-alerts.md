# 2026-12-04: the sign-up alert and the owner welcome actually send (plan lexical-churning-cat)

Jay asked whether he gets an email when someone signs up. He did not, and no new owner had ever been logged
getting the welcome email (self_growth_log: 0 `welcome` rows across the 4 real owner sign-ups since October,
including Abundance on 12-03). Bench: `~/Documents/Design Benches/royalty-signup-alerts-2026-12-04/`
(gen-migration.py, pglite/run.mjs 28 checks + mut.py 13/13, edge-mut.py 14/14, owner-signup-test.mjs).

## Cause (confirmed live)
`handle_new_user()` built both webhook URLs from `current_setting('supabase.url', true)` and sent
`current_setting('supabase.service_role_key', true)`. The migration's pre-flight printed both as unset in
prod (`supabase.url set: f, service_role_key set: f`). The calls sit in EXCEPTION blocks (the April fix for
the sign-up 500), so they failed without a trace. The sign-up itself always worked.

## LIVE 2026-12-04 (UTC)
- 11:29:51 edge fn `smb-lifecycle-email` (`--use-api`, verify_jwt false). Deployed sources of it,
  signup-notify and `_shared/email-template.ts` were downloaded and matched the repo first.
- 11:30:23 migration `20261204000001_signup_alert_welcome_on_confirm.sql` (0725 quarantined + restored,
  dry run showed only this file). Pre-flight: live body md5 = 20261122000006's. Post-flight OK.
- 11:30:32 push `8d4214a..034b733` to netlify-repo main (no frontend change).

## What changed
- `handle_new_user`: only the two webhook blocks. Project URL written out (as Round D's drain job), no key.
  signup-notify gets `{user_id, org_name, org_slug}` at sign-up (it reads the rest from Auth).
- The owner welcome moved to `on_auth_user_email_confirmed` (AFTER UPDATE OF email_confirmed_at, NULL → value,
  owners only). At INSERT the address is unconfirmed: the welcome's "Go to Your Dashboard" sat next to
  "Confirm your email" and led to a login that refuses them. An owner created already confirmed still gets
  it at INSERT.
- `smb-lifecycle-email`: one keyless call (`_shared/keyless-welcome.ts`): `type: 'welcome'` for an owner
  confirmed in the last 10 minutes with no completed welcome yet; address and name from Auth, name made
  plain. Every other call is service-role only, as before.

## Verified live
- Refusal-only calls: no key + winback → 403; bad uuid → 403; unknown user → 403; Abundance (confirmed
  12-03) → 409 "Not a new confirmation".
- Owner sign-up the Auth way (admin createUser unconfirmed → generate_link signup → /verify), plus-address
  `jay+royaltyowner1204@24hour.design`: org "Owner1204's Organization"; no welcome before confirming;
  signup-notify log "Signup notify sent for user c872f309-…" 11:31:58 (200); welcome logged `completed`
  11:32:12, 1.6 s after confirming (Resend `01a240d3-7e08-7be2-bbda-42f72447a6dc`). Org marked internal.
- `/`, `/app/signup`, `/app/login`, `/pricing.html` 200 after the push.

## Data fixed
- "plan's Organization" (11-25 test) marked internal (owed since 11-25).
- 4 outreach_queue drafts to test-signup@example.com set `bounced`: Resend 422 every 30 min since 09-08
  (send-approved-outreach puts a failed send back to `draft`, so a bad address retries forever).

## Found, not changed
- The service-role key in the repo's `.env` is not the value the edge functions hold: a call with it gets
  "Service role only" from smb-lifecycle-email. It still works for PostgREST. Same before this change.
- send-approved-outreach retries a failed send forever (status back to `draft`). Fixed: follow-up below.
- The welcome copy says "describe your business, and Royal will build your loyalty program": a new owner
  already built one on the sign-up page. Fixed: follow-up below.

## Follow-up, LIVE 2026-12-04 (Jay: "fix these", then "deploy them")
- `eee72c0`. smb-lifecycle-email 11:43:03, send-approved-outreach 11:43:09 (`--use-api`, verify_jwt false;
  live sources matched HEAD first). The first deploy attempts were blocked by the auto-mode classifier
  until Jay said "deploy them".
- Welcome copy: the app is waiting in the dashboard as a draft; three steps from the "Your first week" card
  (publish, print the QR sign, join as your first customer); "Open Your Dashboard". The "describe your
  business ... 60 seconds" and "chat with Royal" lines are gone. Live: owner sign-up test
  `jay+royaltyowner1205@24hour.design` → welcome `completed` 11:43:50 (Resend `01a240de-27cd-73f9-89e8-8259c73390b0`);
  "Owner1205's Organization" marked internal.
- Outreach (`_shared/outreach-failure.ts`): Resend 422 → `bounced` at once; anything else → back to `approved`
  (the batch sends approved items; `draft` only came back if veto_window_ends was set and past), 5 attempts in
  all, then `bounced`. Attempts counted from `outreach_failed` rows; an unreadable count stops the item.
  A network error is one failed attempt, not a failed batch. Boot-checked with OPTIONS/GET (no batch run).
- Tests 1877 green; tests/edge-functions/outreach-failure.test.js imports the real module; mutants 14/14
  (bench outreach-mut.py).
- Still open (low risk, not changed): send-approved-outreach treats a call with NO token as the service role
  (the cron sends none), so anyone can trigger a batch, or send one item early by its uuid (ids are random and
  admin-only to read).
