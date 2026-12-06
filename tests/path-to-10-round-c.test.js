/**
 * Plan smooth-pondering-quill, Round C (2026-11-30): make upgrading feel obvious.
 *
 * Before: the upgrade points sold a feature table, not the owner's own numbers; nothing showed what
 * Royal did; a plan picked on Pricing was dropped by the homepage builder and the trial offer waited
 * for a published app (the builder starts a draft); a trialing owner couldn't switch plans (Stripe's
 * portal offers no switch on a no-card trial). Round B's live check also showed "1 automations are
 * on" and a welcome card promising birthday treats nothing sends.
 * Database behaviour is in the bench (pglite/run-c.mjs); these pin the code and the pages.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  decidePlanChange, planChangeTarget, PLAN_CHANGE_MESSAGES,
} from '../supabase/functions/_shared/checkout-rules.ts'
import { CATALOG, PRICE_TO_TIER } from '../supabase/functions/_shared/stripe-prices.ts'
import { buildOwnerDigest } from '../supabase/functions/_shared/owner-digest.ts'

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
function slice(src, start, end) {
  const i = src.indexOf(start)
  expect(i, `start marker: ${start}`).toBeGreaterThan(-1)
  const j = src.indexOf(end, i + start.length)
  expect(j, `end marker: ${end}`).toBeGreaterThan(i)
  return src.slice(i, j)
}

// The dashboard's signal block, run for real (its own helpers, no I18n loaded: English fallbacks).
const DASH = read('app/dashboard.js')
const SIGNAL_BLOCK = slice(DASH, "// ===== The owner's numbers at the upgrade point (get_upgrade_signals) =====", '// ===== Draft state =====')
function dash(supabase, org) {
  return new Function('supabase', 'currentOrganization', `${SIGNAL_BLOCK}; return { lapsedLine, upgradeSignalCard, royalWeekState, loadUpgradeSignals };`)(supabase, org)
}

const FREE_SIG = {
  plan: 'free', lapsed_21d: 12, members: { current: 40, limit: 250 }, emails: { used: 10, limit: 50 },
  quota_blocked_30d: 0, winback_on: false, week: { messages_sent: 0, bonus_points: 0, came_back: 0 },
}

describe('C1: the Free card says the owner\'s own numbers', () => {
  const { lapsedLine, upgradeSignalCard } = dash(null, null)
  it('the line: singular and plural', () => {
    expect(lapsedLine(1)).toBe("1 regular hasn't been back in 3 weeks")
    expect(lapsedLine(12)).toBe("12 regulars haven't been back in 3 weeks")
    expect(lapsedLine(0)).toBe('')
  })
  it('Win-Back off: turn it on (Free sends 50)', () => {
    const c = upgradeSignalCard(FREE_SIG)
    expect(c.title).toBe("12 regulars haven't been back in 3 weeks")
    expect(c.desc).toMatch(/Free sends up to 50 a month/)
    expect(c.cta).toBe('Turn on Win-Back')
    expect(c.href).toBe('/app/automations.html?view=lifecycle')
  })
  it('Win-Back on and the quota stopped sends: Starter', () => {
    const c = upgradeSignalCard({ ...FREE_SIG, winback_on: true, quota_blocked_30d: 7 })
    expect(c.desc).toBe("7 win-backs couldn't go out: Free sends 50 emails a month. Starter sends 1,000.")
    expect(c.href).toBe('/app/upgrade.html')
  })
  it('Win-Back on, more lapsed than emails left: Starter', () => {
    const c = upgradeSignalCard({ ...FREE_SIG, winback_on: true, lapsed_21d: 45, emails: { used: 20, limit: 50 } })
    expect(c.desc).toBe('Free has 30 emails left this month. Starter sends 1,000.')
  })
  it('nothing to say: no card (on and enough emails, nobody lapsed, or a paid plan)', () => {
    expect(upgradeSignalCard({ ...FREE_SIG, winback_on: true })).toBe(null)
    expect(upgradeSignalCard({ ...FREE_SIG, lapsed_21d: 0 })).toBe(null)
    expect(upgradeSignalCard({ ...FREE_SIG, plan: 'starter' })).toBe(null)
    expect(upgradeSignalCard(null)).toBe(null)
  })
})

describe('C2: What Royal did this week', () => {
  const { royalWeekState } = dash(null, null)
  it('hidden until an automation is on or something happened', () => {
    expect(royalWeekState(FREE_SIG)).toBe(null)
    expect(royalWeekState({ ...FREE_SIG, winback_on: true })).toEqual({ sent: 0, points: 0, back: 0, quiet: true })
    expect(royalWeekState({ ...FREE_SIG, week: { messages_sent: 3, bonus_points: 65, came_back: 1 } }))
      .toEqual({ sent: 3, points: 65, back: 1, quiet: false })
  })

  it('loadUpgradeSignals fills the card, the week and the cap line from one RPC', async () => {
    const html = read('app/dashboard.html')
    document.body.innerHTML = html.slice(html.indexOf('<div class="member-cap-warning"'), html.indexOf('<!-- Primary Metrics Cards -->'))
    document.getElementById('member-cap-warning').hidden = false
    const rpc = vi.fn(async () => ({ data: { ...FREE_SIG, winback_on: true, quota_blocked_30d: 2, week: { messages_sent: 4, bonus_points: 115, came_back: 2 } }, error: null }))
    await dash({ rpc }, { id: 'org-1' }).loadUpgradeSignals()
    expect(rpc).toHaveBeenCalledWith('get_upgrade_signals', { p_org_id: 'org-1' })
    expect(document.getElementById('upgrade-signal').hidden).toBe(false)
    expect(document.getElementById('upgrade-signal-cta').getAttribute('href')).toBe('/app/upgrade.html')
    expect(document.getElementById('royal-week').hidden).toBe(false)
    expect(document.getElementById('royal-week-sent').textContent).toBe('4')
    expect(document.getElementById('royal-week-points').textContent).toBe('115')
    expect(document.getElementById('royal-week-back').textContent).toBe('2')
    expect(document.getElementById('royal-week-note').hidden).toBe(true)
    const extra = document.getElementById('member-cap-warning-extra')
    expect(extra.hidden).toBe(false)
    expect(extra.textContent).toBe("12 regulars haven't been back in 3 weeks.")
  })

  it('no cap warning showing: no cap line either', async () => {
    const html = read('app/dashboard.html')
    document.body.innerHTML = html.slice(html.indexOf('<div class="member-cap-warning"'), html.indexOf('<!-- Primary Metrics Cards -->'))
    expect(document.getElementById('member-cap-warning').hidden).toBe(true)
    await dash({ rpc: async () => ({ data: FREE_SIG, error: null }) }, { id: 'org-1' }).loadUpgradeSignals()
    expect(document.getElementById('member-cap-warning-extra').hidden).toBe(true)
    expect(document.getElementById('upgrade-signal').hidden).toBe(false)
  })

  it('a failed RPC changes nothing', async () => {
    const html = read('app/dashboard.html')
    document.body.innerHTML = html.slice(html.indexOf('<div class="member-cap-warning"'), html.indexOf('<!-- Primary Metrics Cards -->'))
    await dash({ rpc: async () => ({ data: null, error: { message: 'x' } }) }, { id: 'org-1' }).loadUpgradeSignals()
    expect(document.getElementById('upgrade-signal').hidden).toBe(true)
    expect(document.getElementById('royal-week').hidden).toBe(true)
  })

  it('the dashboard loads it after the cap warning, never blocking', () => {
    expect(DASH).toMatch(/loadMemberCapWarning\(\)\.then\(loadUpgradeSignals\);/)
    expect(read('app/dashboard.html')).toMatch(/dashboard\.css\?v=3/)
  })

  it('the digest carries the same three lines', () => {
    const e = buildOwnerDigest({
      ownerEmail: 'o@x.com', ownerName: 'Ana', learnings: [], weekStart: 'a', weekEnd: 'b',
      digestData: { week_start: 'a', week_end: 'b', total_automations: 1, week: { messages_sent: 4, bonus_points: 115, came_back: 2 } },
    })
    expect(e.html).toContain('=== WHAT ROYAL DID THIS WEEK ===')
    expect(e.html).toContain('Messages sent: 4')
    expect(e.html).toContain('Bonus points given: 115')
    expect(e.html).toContain('Customers who came back: 2')
  })

  it('all 8 languages have the card and week strings', () => {
    for (const lang of ['en', 'es', 'fr', 'de', 'it', 'pt', 'zh', 'ar']) {
      const d = JSON.parse(read(`i18n/${lang}.json`)).dashboard
      for (const k of ['signalTitleOne', 'signalTitleMany', 'signalDescOff', 'signalDescBlocked', 'signalDescShort', 'signalCtaOn', 'signalCtaStarter', 'weekTitle', 'weekSent', 'weekPoints', 'weekBack', 'weekQuiet']) {
        expect(d[k], `${lang} dashboard.${k}`).toBeTruthy()
      }
      expect(d.signalTitleMany, lang).toMatch(/\{count\}/)
      expect(d.signalDescBlocked, lang).toMatch(/\{blocked\}/)
      expect(d.signalDescShort, lang).toMatch(/\{left\}/)
    }
  })
})

describe('C1: the upgrade page header', () => {
  const UP = read('app/upgrade.js')
  const line = new Function(`${slice(UP, 'function upgradeSignalLine(sig) {', 'async function loadUpgradeSignalLine() {')}; return upgradeSignalLine;`)()
  it('Free: lapsed regulars, the customer cap once it is half used, blocked sends', () => {
    expect(line({ ...FREE_SIG, members: { current: 210, limit: 250 }, quota_blocked_30d: 3 }))
      .toBe("12 regulars haven't been back in 3 weeks. 210 of 250 customer spots used. 3 messages couldn't go out on Free's 50 emails.")
    expect(line({ ...FREE_SIG, lapsed_21d: 1 })).toBe("1 regular hasn't been back in 3 weeks.")
    expect(line({ ...FREE_SIG, lapsed_21d: 0 })).toBe('')
    expect(line({ ...FREE_SIG, plan: 'growth' })).toBe('')
  })
  it('the page has the line and loads it after the plan renders', () => {
    expect(read('app/upgrade.html')).toMatch(/id="upgrade-signal-line"[^>]*hidden><\/p>/)
    expect(slice(UP, 'async function initUpgrade() {', '\n}\n')).toMatch(/loadUpgradeSignalLine\(\);/)
  })
})

describe('C3: the funnel keeps the plan', () => {
  it('the homepage builder passes a plan picked on Pricing to sign-up', () => {
    const src = read('script.js')
    const s = slice(src, "let pickedPlan = '';", 'window.location.href')
    expect(s).toMatch(/sessionStorage\.getItem\('royalty_plan_intent'\)/)
    expect(s).toMatch(/\['starter', 'growth', 'scale'\]\.includes\(pickedPlan\) \? '&plan=' \+ pickedPlan : ''/)
    for (const page of ['index.html', 'pricing.html']) expect(read(page), page).toMatch(/script\.js\?v=28"/)
  })
  it('a draft app no longer hides the offer', () => {
    const src = read('app/plan-offer.js')
    expect(src).not.toMatch(/return 'no_published_app'/)
    for (const lang of ['en', 'es', 'fr', 'de', 'it', 'pt', 'zh', 'ar']) {
      const p = JSON.parse(read(`i18n/${lang}.json`)).planOffer
      expect(p.eyebrowDraft, lang).toBeTruthy()
      expect(p.draftNote, lang).toBeTruthy()
    }
  })
})

describe('C4: switch plans during a trial', () => {
  const OWNER = { role: 'owner', is_impersonating: false }
  const TRIAL = { plan_type: 'subscription', subscription_status: 'trialing', stripe_subscription_id: 'sub_1' }
  const NOW = 1_800_000_000
  const sub = (price, extra = {}) => ({ id: 'sub_1', status: 'trialing', trial_end: NOW + 86400 * 7, items: { data: [{ id: 'si_1', price: { id: price } }] }, ...extra })

  it('who may switch, to what', () => {
    expect(decidePlanChange({ tier: 'starter', org: TRIAL, membership: OWNER })).toEqual({ ok: true, status: 200, code: 'ok' })
    expect(decidePlanChange({ tier: 'starter', org: TRIAL, membership: { role: 'admin' } }).ok).toBe(true)
    expect(decidePlanChange({ tier: 'pro', org: TRIAL, membership: OWNER }).code).toBe('invalid_plan')
    expect(decidePlanChange({ tier: 'royalty_pro', org: TRIAL, membership: OWNER }).code).toBe('invalid_plan')
    expect(decidePlanChange({ tier: 'starter', org: TRIAL, membership: { role: 'member' } }).code).toBe('not_owner_or_admin')
    expect(decidePlanChange({ tier: 'starter', org: TRIAL, membership: null }).code).toBe('not_owner_or_admin')
    expect(decidePlanChange({ tier: 'starter', org: TRIAL, membership: { role: 'owner', is_impersonating: true } }).code).toBe('impersonating')
    expect(decidePlanChange({ tier: 'starter', org: { plan_type: 'free' }, membership: OWNER }).code).toBe('no_subscription')
    expect(decidePlanChange({ tier: 'starter', org: { ...TRIAL, subscription_status: 'active' }, membership: OWNER }).code).toBe('not_trialing')
  })

  it('swaps the plan item, keeps the billing period and the trial end', () => {
    const t = planChangeTarget(sub(CATALOG.growth_monthly.price), 'starter', CATALOG, PRICE_TO_TIER, NOW)
    expect(t).toEqual({ ok: true, itemId: 'si_1', fromPrice: CATALOG.growth_monthly.price, toPrice: CATALOG.starter_monthly.price, toKey: 'starter_monthly', trialEnd: NOW + 86400 * 7 })
    const a = planChangeTarget(sub(CATALOG.growth_annual.price), 'scale', CATALOG, PRICE_TO_TIER, NOW)
    expect(a.ok && a.toKey).toBe('scale_annual')
  })

  it('refuses: same plan, not trialing, trial over, no plan item', () => {
    expect(planChangeTarget(sub(CATALOG.growth_monthly.price), 'growth', CATALOG, PRICE_TO_TIER, NOW).code).toBe('same_plan')
    expect(planChangeTarget(sub(CATALOG.growth_monthly.price, { status: 'active' }), 'starter', CATALOG, PRICE_TO_TIER, NOW).code).toBe('not_trialing')
    expect(planChangeTarget(sub(CATALOG.growth_monthly.price, { trial_end: NOW - 1 }), 'starter', CATALOG, PRICE_TO_TIER, NOW).code).toBe('not_trialing')
    expect(planChangeTarget(sub(CATALOG.royalty_pro_monthly.price), 'starter', CATALOG, PRICE_TO_TIER, NOW).code).toBe('no_plan_item')
    expect(planChangeTarget(sub('price_unknown'), 'starter', CATALOG, PRICE_TO_TIER, NOW).code).toBe('no_plan_item')
    for (const code of ['invalid_plan', 'not_owner_or_admin', 'impersonating', 'no_subscription', 'not_trialing', 'no_plan_item', 'same_plan']) {
      expect(PLAN_CHANGE_MESSAGES[code], code).toBeTruthy()
    }
  })

  it('the function: gateway JWT, rules before Stripe, own customer only, no proration, trial end kept', () => {
    const src = read('supabase/functions/change-plan/index.ts')
    expect(read('supabase/config.toml')).toMatch(/\[functions\.change-plan\]\n(#[^\n]*\n)*verify_jwt = true\n/)
    const decision = src.indexOf('const decision = decidePlanChange({ tier, org, membership })')
    const retrieve = src.indexOf('stripe.subscriptions.retrieve(')
    const update = src.indexOf('stripe.subscriptions.update(')
    expect(decision).toBeGreaterThan(-1)
    expect(decision).toBeLessThan(retrieve)
    expect(retrieve).toBeLessThan(update)
    expect(src).toMatch(/if \(org\.stripe_customer_id && sub\.customer !== org\.stripe_customer_id\)/)
    const call = slice(src, 'stripe.subscriptions.update(sub.id, {', '})')
    expect(call).toMatch(/items: \[\{ id: target\.itemId, price: target\.toPrice \}\]/)
    expect(call).toMatch(/proration_behavior: 'none'/)
    expect(call).toMatch(/trial_end: target\.trialEnd/)
    expect(src).toMatch(/code: 'billing_unavailable'/)
    expect(src).not.toMatch(/error: \(error as Error\)\.message/)
  })
})

describe('Round B copy fixes', () => {
  it('the welcome card no longer promises birthday treats, and says "1 automation is on"', () => {
    const wb = read('app/welcome-banner.js')
    expect(wb).not.toMatch(/birthday treats/)
    expect(wb).toMatch(/on === 1\s*\? t\('welcome\.automationsOnDescOne'/)
    for (const lang of ['en', 'es', 'fr', 'de', 'it', 'pt', 'zh', 'ar']) {
      const w = JSON.parse(read(`i18n/${lang}.json`)).welcome
      expect(w.automationsOnDescOne, lang).toBeTruthy()
      expect(w.automationsOnDescOne, lang).not.toMatch(/\{count\}/)
    }
    const en = JSON.parse(read('i18n/en.json')).welcome
    for (const k of ['automationsDesc', 'automationsOnDesc', 'automationsOnDescOne', 'automationsReadyDesc']) {
      expect(en[k], k).not.toMatch(/birthday/i)
    }
  })
})
