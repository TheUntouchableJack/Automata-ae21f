/**
 * Royalty's Stripe catalog (plan tingly-beaming-owl, 2026-11-26).
 *
 * Royalty moved from the shared "Language App AI" Stripe account to its own account "Royalty".
 * One list, _shared/stripe-prices.ts, now feeds both create-checkout-session (price key -> id) and
 * stripe-webhook (id -> tier). These tests pin that the two agree, that the amounts match what
 * the app tells owners (app/plan-limits.js), and that the old account's IDs stay mapped.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  CATALOG, PRICES, PRICE_TO_TIER, LEGACY_PRICE_TO_TIER, ADDON_PRICE_IDS, ENTERPRISE_PRICE,
} from '../../supabase/functions/_shared/stripe-prices.ts'
import { kindOf } from '../../supabase/functions/_shared/checkout-rules.ts'

const root = path.resolve(__dirname, '../..')
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8')

// plan-limits.js assigns window.PLAN_LIMITS; run it against a stand-in window.
function loadPlanLimits() {
  const win = {}
  // eslint-disable-next-line no-new-func
  new Function('window', read('app/plan-limits.js'))(win)
  return win.PLAN_LIMITS
}
const PLAN_LIMITS = loadPlanLimits()

const NINE_KEYS = [
  'starter_monthly', 'starter_annual', 'growth_monthly', 'growth_annual', 'scale_monthly', 'scale_annual',
  'royalty_pro_monthly', 'sms_bundle_100', 'email_bundle_5000',
]
const NEW_IDS = [...Object.values(CATALOG).map((e) => e.price), ENTERPRISE_PRICE]

describe('the catalog', () => {
  it('sells the same 9 price keys as before, each one a kind checkout knows', () => {
    expect(Object.keys(PRICES).sort()).toEqual([...NINE_KEYS].sort())
    for (const key of NINE_KEYS) expect(kindOf(key)).not.toBe(null)
  })

  it('every price is a real Stripe price ID, none left as a placeholder', () => {
    for (const id of NEW_IDS) {
      expect(id).toMatch(/^price_[A-Za-z0-9]{14,}$/)
      expect(id).not.toMatch(/TBD/)
    }
    expect(new Set(NEW_IDS).size).toBe(NEW_IDS.length)
  })

  it('no new ID is one of the old account\'s', () => {
    for (const id of NEW_IDS) expect(LEGACY_PRICE_TO_TIER[id]).toBeUndefined()
    // The old account's IDs all carry its suffix; the new account's must not.
    for (const id of Object.keys(LEGACY_PRICE_TO_TIER)) expect(id).toContain('GNy14i1og8')
    for (const id of NEW_IDS) expect(id).not.toContain('GNy14i1og8')
    // ...and every new one carries the Royalty account's (acct_1Ufy2PPrn2eWUq0r)
    for (const id of NEW_IDS) expect(id).toContain('Prn2eWUq0r')
  })
})

describe('amounts match app/plan-limits.js', () => {
  it('Starter / Growth / Scale, monthly and annual (annual = 12 x the per-month annual price)', () => {
    for (const tier of ['starter', 'growth', 'scale']) {
      const plan = PLAN_LIMITS.subscription[tier]
      expect(CATALOG[`${tier}_monthly`].usd).toBe(plan.price_monthly)
      expect(CATALOG[`${tier}_annual`].usd).toBeCloseTo(plan.price_annual * 12, 0)
    }
    // The yearly totals the pricing page states
    expect(CATALOG.starter_annual.usd).toBe(191.90)
    expect(CATALOG.growth_annual.usd).toBe(383.90)
    expect(CATALOG.scale_annual.usd).toBe(767.90)
  })

  it('Royalty Pro $79 a month; bundles $15 and $10', () => {
    expect(CATALOG.royalty_pro_monthly.usd).toBe(PLAN_LIMITS.royalty_pro.price_monthly)
    expect(CATALOG.sms_bundle_100.usd).toBe(15)
    expect(CATALOG.email_bundle_5000.usd).toBe(10)
  })
})

describe('PRICES <-> PRICE_TO_TIER', () => {
  it('every plan price checkout sells maps back to its own tier and billing', () => {
    for (const tier of ['starter', 'growth', 'scale']) {
      for (const billing of ['monthly', 'annual']) {
        expect(PRICE_TO_TIER[PRICES[`${tier}_${billing}`]]).toEqual({ tier, billing })
      }
    }
  })

  it('the add-on maps as the add-on, and is the only new add-on ID', () => {
    expect(PRICE_TO_TIER[PRICES.royalty_pro_monthly]).toEqual({ tier: 'royalty_pro', billing: 'monthly', isAddOn: true })
    expect(ADDON_PRICE_IDS.has(PRICES.royalty_pro_monthly)).toBe(true)
    expect(ADDON_PRICE_IDS.has('price_1SyfQGGNy14i1og8jvmoWMxo')).toBe(true) // the old account's add-on
    expect(ADDON_PRICE_IDS.size).toBe(2)
    for (const key of NINE_KEYS.filter((k) => k !== 'royalty_pro_monthly')) {
      expect(ADDON_PRICE_IDS.has(PRICES[key])).toBe(false)
    }
  })

  it('bundles are not tiers (the webhook credits them by metadata)', () => {
    expect(PRICE_TO_TIER[PRICES.sms_bundle_100]).toBeUndefined()
    expect(PRICE_TO_TIER[PRICES.email_bundle_5000]).toBeUndefined()
  })

  it('Enterprise maps to the unlimited legacy max tier', () => {
    expect(PRICE_TO_TIER[ENTERPRISE_PRICE]).toEqual({ tier: 'max', billing: 'monthly' })
  })

  it('every old-account ID is still mapped, unchanged', () => {
    for (const [id, info] of Object.entries(LEGACY_PRICE_TO_TIER)) expect(PRICE_TO_TIER[id]).toEqual(info)
    expect(Object.keys(LEGACY_PRICE_TO_TIER)).toHaveLength(12)
  })
})

describe('both functions read the one list', () => {
  const checkout = read('supabase/functions/create-checkout-session/index.ts')
  const webhook = read('supabase/functions/stripe-webhook/index.ts')

  it('create-checkout-session imports PRICES and keeps no price map of its own', () => {
    expect(checkout).toMatch(/import \{ PRICES, ADDON_PRICE_IDS \} from '\.\.\/_shared\/stripe-prices\.ts'/)
    expect(checkout).not.toMatch(/const PRICES\b/)
    expect(checkout).not.toMatch(/price_1\w+/)
  })

  it('stripe-webhook imports PRICE_TO_TIER and keeps no price map of its own', () => {
    expect(webhook).toMatch(/import \{ PRICE_TO_TIER \} from '\.\.\/_shared\/stripe-prices\.ts'/)
    expect(webhook).not.toMatch(/const PRICE_TO_TIER\b/)
    expect(webhook).not.toMatch(/price_1\w+/)
  })

  it('the shared file imports nothing (so vitest and Deno both load it as is)', () => {
    expect(read('supabase/functions/_shared/stripe-prices.ts')).not.toMatch(/^import /m)
  })
})
