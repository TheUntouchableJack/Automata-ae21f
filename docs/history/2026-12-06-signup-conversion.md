# 2026-12-06 — Sign-up conversion round (plan new-sign-up-how-nested-harp)

Started from Janice's sign-up alert (06:40Z, Google → home page → sign-up, unconfirmed). Jay: "go, but
hold off on emails".

## Found
- **The owner onboarding drip had never sent anything past the welcome.** royalty-self-growth claimed each
  onboarding row on its first nightly run, left it with `continue` (the welcome counts as "sent today", so the
  20-hour gap wasn't up) without releasing the claim, and only ever claimed unclaimed rows. Every onboarding
  row since July sat at step 1 under a dead run's id. The step delays were also 0 (automation_definitions
  delay_minutes 0, no delay_hours), and step 3 was "Meet Royal" while Royal AI is off.
- Owners who never confirm get nothing (the welcome waits for confirmation). Janice: unconfirmed 7 h on.
- Real owners since May: 7 sign-ups → 6 confirmed → 3 drafts → 0 published → 0 paid.
- PostHog misses visits (Janice's home page, Abundance entirely). A second visitor (Android, Google) typed in
  the home-page box, was rejected silently (too short), took 4 minutes, reached sign-up and left after 1.7 s.
  The phone sign-up page itself renders fine (Playwright Pixel 7, live): no layout bug found.

## LIVE 2026-12-06 (UTC)
- 13:32:05 migration `20261206000001_owner_drip_fix_confirm_reminder.sql` (20260725000001 quarantined + restored).
- 13:32:13 edge functions royalty-self-growth, smb-lifecycle-email, signup-notify, confirm-reminder (new,
  verify_jwt = false), `--use-api`. Live source of the three existing ones equalled the previous commit.
- 13:32:20 push `86a0336` to netlify-repo main; live 13:32:46 (script.js, admin.js, styles.css byte-equal).

## Switches (both HELD)
```sql
UPDATE automation_sequences SET hold_sends = false WHERE sequence_key = 'onboarding';       -- drip sends
UPDATE automation_sequences SET hold_sends = false WHERE sequence_key = 'confirm_reminder'; -- reminders send
```
Held = each run writes `self_growth_log` `lifecycle_email_held` (status `skipped`), once per owner and email.
Before turning reminders on: one test with a jay+ address (magic link from `generateLink` confirms an
unconfirmed user and signs in; not yet exercised live).

## Checks
- vitest 1918/1918. drip-processor.test.js runs the real processor on a fake client; 9/9 mutants killed
  (bench `~/Documents/Design Benches/royalty-signup-conversion-2026-12-06/mut-drip.py`).
- PGlite 37 checks on the migration, 15/15 mutants killed (bench `pglite/`).
- Live: confirm-reminder → `{"status":"held","candidates":1,"held":1}` (Janice, stage 1), again → held 0;
  anon → 42501 on both RPCs and the table; claims left: none; open onboarding rows: Abundance, Janice.
- Live site walk (phone + desktop): hint shows on "coffee", hides on typing; business field on direct
  sign-up, absent on `?onboarding=true`; no page errors.
- Owed: tonight's 23:00Z run should log one held `onboarding_publish` for Abundance and leave no claims.

## Noticed, not changed
- royalty-self-growth has no caller check: any POST runs the whole nightly loop.
- `GET /auth/v1/admin/users` (list) returns 500 "Database error finding users"; single-user GET works.
- royalty-self-growth still names `claude-opus-4-6` / `claude-sonnet-4-6`.
- `_shared/milestone-checker.ts:40` fails `deno check` (`.catch` on a PromiseLike); deploys bundle anyway.
