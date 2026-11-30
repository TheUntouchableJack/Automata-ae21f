# 2026-11-30: Royalty's own Stripe account goes live; the webhook had never verified an event

Plans: tingly-beaming-owl (the account, 2026-11-26) and quizzical-pine (the webhook fix). Branch `plan-offer`.
Bench: `~/Documents/Design Benches/royalty-stripe-account-2026-11-26/` (`mut.mjs`, `deno-signature-probe.ts`,
logs).

## Shipped (times UTC)

- 11:26:11-18 edge functions `create-checkout-session`, `stripe-webhook`, `create-portal-session`,
  `cancel-subscription` (`--use-api`), built from `d378b59`: price IDs from Royalty's account
  `acct_1Ufy2PPrn2eWUq0r`, Stripe Tax off, Settings bundles on hosted checkout, dead automation seeders gone.
- 11:26:44 frontend `d378b59` pushed to netlify-repo main, live 11:27:10.
- 11:42:50 `stripe-webhook` v38 from `a548650` (signature fix below); main = `a548650`.
- ~11:50 Jay replaced `STRIPE_WEBHOOK_SECRET` with the signing secret of "Royalty stripe-webhook".

## The webhook never verified an event

Jay's first trial checkout (11:35) got two deliveries answered 200 `{"received": false, "error": "Invalid
signature"}`. The org row did not change, and a 200 means Stripe never retries. There were two causes, one
behind the other:

1. **Code.** `stripe.webhooks.constructEvent` is synchronous, and Stripe's Deno build only has async crypto,
   so it threw "SubtleCryptoProvider cannot be used in a synchronous context" for every event, whatever the
   secret. The handler turned that into 200, so the failure never showed. ("Webhook fixed (was returning
   400, now 200)" in Feb only hid it.) Fix: `constructEventAsync(..., undefined,
   Stripe.createSubtleCryptoProvider())`, and a failed signature now answers **400**.
2. **Secret.** After the fix, a resend got a real 400. Supabase's digest of `STRIPE_WEBHOOK_SECRET` is
   sha256 of the value (checked against `SUPABASE_URL`), and it did not match the endpoint's signing
   secret. The comparison ran inside the Stripe page, so the secret never left it.

Tests: vitest 1739/1739 (2 new: async with the crypto provider, never sync; failure branch answers 400).
`mut.mjs` 42/42 killed (3 new: back to sync, async without the provider, failure back to 200).
`deno-signature-probe.ts` is the runtime check vitest can't do: sync throws, async accepts the right secret,
rejects a wrong one.

## Live checks (test org "plan's Organization", jay+p)

- Resent `checkout.session.completed` then `invoice.payment_succeeded`: both 200 `received: true`.
  Org: `subscription_tier` growth, `subscription_status` trialing, `sub_1UhSrc…`; upgrade page "Growth ·
  Trial"; dashboard offer gone.
- A second checkout while the trial runs: **409 `already_subscribed`**.
- Portal cancel (at period end): `customer.subscription.updated` arrived live, `subscription_cancel_at` =
  Dec 14. Then "Cancel now" in the dashboard: `customer.subscription.deleted` → `plan_type` free, status
  canceled, subscription unlinked. Upgrade page "Free", buttons "Subscribe" (trial used), no offer.
- **Failed: the portal offers no plan switching for a no-card trial.** It shows only "Add payment
  method" and "Cancel subscription". Plan switching is configured (the portal preview shows "Update
  subscription" for a paying subscription). Stripe's docs list cases where the portal allows cancel but
  not update, and say a plan change during a trial ends the trial and bills now. With no card, that is
  the likely reason. Not proven. Until a card is on file, a trialing owner can't change plans from
  "Change Plan"/"Manage Billing".

## Cleanup (D4)

20 products archived in the old Language App AI account (`acct_18KjPrGNy14i1og8`): 17 "Royalty …"
(Starter/Growth/Scale ×3 generations, Pro, Pro Add-on ×2, Max ×2, Enterprise), the two credit bundles
(their price `price_1Szjh5…` is in Royalty's history only) and 3 "Automata …" (Royalty's old name).
46 active products remain there: Shuō's and client products, untouched. Archiving can be undone.

## Not changed, noticed

- The webhook's outer `catch` still answers 200 after recording the event as processed, so an error while
  processing is never retried.
- The upgrade page's plan bar doesn't say a subscription is set to cancel (`subscription_cancel_at`).
- `organizations.plan` still reads `free` on a subscribed org. Nothing in app/ or functions reads it.
- The Language App AI dashboard shows "Set the minimum in USD to cover your negative balance".
