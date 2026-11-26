// Royalty's Stripe catalog: one list that create-checkout-session (price key -> price id) and
// stripe-webhook (price id -> tier) both read, so the two can't drift apart.
//
// Plan tingly-beaming-owl (2026-11-26): Royalty moved to its own Stripe account "Royalty"
// (acct_1Ufy2PPrn2eWUq0r). Its prices are below. The old account (acct_18KjPrGNy14i1og8, now
// "Language App AI") keeps its IDs in LEGACY_PRICE_TO_TIER only, so an event that still names
// one can't null out a tier.
//
// This file imports nothing, so vitest can load it directly (tests/edge-functions/stripe-prices.test.js).

export type CatalogEntry = {
  price: string
  usd: number
  tier?: string
  billing?: 'monthly' | 'annual'
  isAddOn?: boolean
}

export type TierInfo = { tier: string; billing: string; isAddOn?: boolean }

/** What checkout sells, by the price key the browser sends. Amounts match app/plan-limits.js.
 *  Live prices created 2026-11-26 in acct_1Ufy2PPrn2eWUq0r (products carry tax code txcd_10103001). */
export const CATALOG: Record<string, CatalogEntry> = {
  starter_monthly:     { price: 'price_1UfzZfPrn2eWUq0rr95kR522', usd: 19.99,  tier: 'starter', billing: 'monthly' },
  starter_annual:      { price: 'price_1UfzaGPrn2eWUq0rsfBDjuEe',  usd: 191.90, tier: 'starter', billing: 'annual' },
  growth_monthly:      { price: 'price_1Ufzb1Prn2eWUq0rg3Ulysl9',  usd: 39.99,  tier: 'growth',  billing: 'monthly' },
  growth_annual:       { price: 'price_1UfzbUPrn2eWUq0rSmtoHTUw',   usd: 383.90, tier: 'growth',  billing: 'annual' },
  scale_monthly:       { price: 'price_1Ufzc9Prn2eWUq0rEpin1uEV',   usd: 79.99,  tier: 'scale',   billing: 'monthly' },
  scale_annual:        { price: 'price_1UfzcdPrn2eWUq0rOgfkjbdp',    usd: 767.90, tier: 'scale',   billing: 'annual' },
  // Royalty Pro add-on for AppSumo lifetime orgs
  royalty_pro_monthly: { price: 'price_1UfzdKPrn2eWUq0rEUf785SS',     usd: 79,     tier: 'royalty_pro', billing: 'monthly', isAddOn: true },
  // Messaging bundles (one-time)
  sms_bundle_100:      { price: 'price_1Ufzg4Prn2eWUq0r4ksUYUb1',         usd: 15 },
  email_bundle_5000:   { price: 'price_1UfzgyPrn2eWUq0r37rzo5n7',      usd: 10 },
}

/** Custom Enterprise ($299.99/mo): not sold through checkout, set up by hand; maps to the legacy unlimited 'max' tier. */
export const ENTERPRISE_PRICE = 'price_1UfzetPrn2eWUq0rnZfIUbBI'

/** The old account's price IDs (acct_18KjPrGNy14i1og8). Nothing new is sold on them. */
export const LEGACY_PRICE_TO_TIER: Record<string, TierInfo> = {
  'price_1Tw1zTGNy14i1og8ph2ry11H': { tier: 'starter', billing: 'monthly' },
  'price_1Tw1zUGNy14i1og8g2c0mYyd': { tier: 'starter', billing: 'annual' },
  'price_1Tw1zUGNy14i1og8Kvd7XmNy': { tier: 'growth', billing: 'monthly' },
  'price_1Tw1zVGNy14i1og8Nij2gkJW': { tier: 'growth', billing: 'annual' },
  'price_1Tw1zWGNy14i1og89Xtfieg1': { tier: 'scale', billing: 'monthly' },
  'price_1Tw1zWGNy14i1og8YbHmyYst': { tier: 'scale', billing: 'annual' },
  // $299/$749 Pro/Max, retired 2026-07-22
  'price_1SziieGNy14i1og8BYi4vv84': { tier: 'pro', billing: 'monthly' },
  'price_1SziifGNy14i1og8tiGIwHdw': { tier: 'pro', billing: 'annual' },
  'price_1SzijTGNy14i1og8hsd8qFiJ': { tier: 'max', billing: 'monthly' },
  'price_1SzijUGNy14i1og8bCVXvQdx': { tier: 'max', billing: 'annual' },
  'price_1SyfQGGNy14i1og8jvmoWMxo': { tier: 'royalty_pro', billing: 'monthly', isAddOn: true },
  'price_1Tw2OiGNy14i1og8ArrFmgDF': { tier: 'max', billing: 'monthly' },
}

/** Price key -> price ID, for create-checkout-session. */
export const PRICES: Record<string, string> = Object.fromEntries(
  Object.entries(CATALOG).map(([key, e]) => [key, e.price]),
)

/** Price ID -> tier, for stripe-webhook. Bundles are absent: the webhook credits them by metadata. */
export const PRICE_TO_TIER: Record<string, TierInfo> = {
  ...LEGACY_PRICE_TO_TIER,
  ...Object.fromEntries(
    Object.values(CATALOG)
      .filter((e) => e.tier)
      .map((e) => [e.price, { tier: e.tier!, billing: e.billing!, ...(e.isAddOn ? { isAddOn: true } : {}) }]),
  ),
  [ENTERPRISE_PRICE]: { tier: 'max', billing: 'monthly' },
}

/** Every price ID, old account or new, that is the Royalty Pro add-on. */
export const ADDON_PRICE_IDS: Set<string> = new Set(
  Object.entries(PRICE_TO_TIER).filter(([, info]) => info.isAddOn).map(([id]) => id),
)
