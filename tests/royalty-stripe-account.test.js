/**
 * Plan tingly-beaming-owl (2026-11-26): Royalty gets its own Stripe account, plus the round's fixes.
 *
 * - Settings bundles: the embedded checkout was tied to the old account's publishable key. Bundles
 *   now open Stripe's hosted page and come back with ?bundle=success|canceled.
 * - Portal and cancel: Stripe's own error text no longer reaches the browser, and an old-account
 *   customer or subscription gets a plain answer instead of a 500.
 * - Starter automations: both seeders removed (Jay, option A): they never worked (42703 since
 *   a1eb716, 2026-02-18) and their rows would never have been listed or run.
 * (Catalog and checkout rules: tests/edge-functions/stripe-prices.test.js, checkout-rules.test.js.)
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const SETTINGS_JS = read('app/settings.js')
const SETTINGS_HTML = read('app/settings.html')

/** The text of a top-level `async function name(...) { ... }` (ends at the first line that is just `}`). */
function fnSource(src, name) {
  const m = src.match(new RegExp(`async function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}\\n`))
  if (!m) throw new Error(`${name} not found`)
  return m[0]
}

// ── Settings bundles: Stripe-hosted checkout ────────────────────────────────────────────────────

describe('Settings bundles open Stripe\'s hosted page', () => {
  let fetchMock

  async function buy(bundleKey, response) {
    document.body.innerHTML = `<button class="bundle-buy-btn" data-bundle="${bundleKey}">Buy Now</button>`
    window.location.origin = 'https://royaltyapp.ai'
    window.location.assign = vi.fn()
    fetchMock = vi.fn(async () => response)
    const showToast = vi.fn()
    // eslint-disable-next-line no-new-func
    await new Function('fetch', 'getValidSession', 'currentOrganization', 'showToast',
      `${fnSource(SETTINGS_JS, 'handleBundlePurchase')}; return handleBundlePurchase(${JSON.stringify(bundleKey)});`,
    )(fetchMock, async () => ({ access_token: 'tok' }), { id: 'org-1' }, showToast)
    return { showToast, btn: document.querySelector('.bundle-buy-btn') }
  }

  const ok = (body) => ({ ok: true, json: async () => body })

  it('asks for a hosted session that returns to Settings, then goes to Stripe', async () => {
    const { showToast, btn } = await buy('sms_bundle_100', ok({ url: 'https://checkout.stripe.com/c/pay/cs_live_x' }))
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body).toEqual({
      priceKey: 'sms_bundle_100',
      organizationId: 'org-1',
      embedded: false,
      successUrl: 'https://royaltyapp.ai/app/settings.html?bundle=success',
      cancelUrl: 'https://royaltyapp.ai/app/settings.html?bundle=canceled',
    })
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/functions\/v1\/create-checkout-session$/)
    expect(window.location.assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_live_x')
    expect(showToast).not.toHaveBeenCalled()
    expect(btn.disabled).toBe(true) // stays busy while the browser leaves
  })

  it('a refusal or a missing url shows the server\'s words and gives the button back', async () => {
    let r = await buy('email_bundle_5000', { ok: false, json: async () => ({ error: 'Checkout is unavailable right now. Please try again in a few minutes.' }) })
    expect(window.location.assign).not.toHaveBeenCalled()
    expect(r.showToast).toHaveBeenCalledWith('Checkout is unavailable right now. Please try again in a few minutes.', 'error')
    expect(r.btn.disabled).toBe(false)
    expect(r.btn.innerHTML).toBe('Buy Now')

    r = await buy('email_bundle_5000', ok({ sessionId: 'cs_1' }))
    expect(window.location.assign).not.toHaveBeenCalled()
    expect(r.showToast).toHaveBeenCalledWith('Failed to start checkout', 'error')

    r = await buy('email_bundle_5000', { ok: false, json: async () => { throw new Error('not json') } })
    expect(r.showToast).toHaveBeenCalledWith('Failed to start checkout', 'error')
  })

  describe('coming back from Stripe', () => {
    // The ?success / ?canceled / ?bundle block at the end of setupEventListeners
    const block = SETTINGS_JS.slice(
      SETTINGS_JS.indexOf('    const urlParams = new URLSearchParams(window.location.search);'),
      SETTINGS_JS.indexOf('function setupUserMenu()'),
    ).replace(/\n\}\n\s*$/, '\n')

    function land(search) {
      window.location.search = search
      window.location.pathname = '/app/settings.html'
      const calls = { switchTab: vi.fn(), showToast: vi.fn(), celebrate: vi.fn() }
      const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {})
      // eslint-disable-next-line no-new-func
      new Function('switchTab', 'showToast', 'celebrate', block)(calls.switchTab, calls.showToast, calls.celebrate)
      return { ...calls, replaceState }
    }

    beforeEach(() => { window.t = undefined; vi.restoreAllMocks() })

    it('?bundle=success opens the Plan tab and says the credits are on their way', () => {
      const r = land('?bundle=success')
      expect(r.switchTab).toHaveBeenCalledWith('plan')
      expect(r.showToast).toHaveBeenCalledWith('Payment received. Your credits will be added in a moment.', 'success')
      expect(r.celebrate).toHaveBeenCalled()
      expect(r.replaceState).toHaveBeenCalled()
    })

    it('?bundle=canceled opens the Plan tab and says nothing was charged', () => {
      const r = land('?bundle=canceled')
      expect(r.switchTab).toHaveBeenCalledWith('plan')
      expect(r.showToast).toHaveBeenCalledWith('Checkout canceled. No charges were made.', 'info')
      expect(r.celebrate).not.toHaveBeenCalled()
    })

    it('uses the translated words when i18n is loaded', () => {
      window.t = (k) => `T:${k}`
      expect(land('?bundle=success').showToast).toHaveBeenCalledWith('T:toasts.bundlePurchased', 'success')
    })

    it('a plain visit does nothing', () => {
      const r = land('')
      expect(r.switchTab).not.toHaveBeenCalled()
      expect(r.showToast).not.toHaveBeenCalled()
    })
  })

  it('the toast is translated in all 8 languages', () => {
    for (const lang of ['en', 'es', 'fr', 'de', 'it', 'pt', 'zh', 'ar']) {
      const v = JSON.parse(read(`i18n/${lang}.json`)).toasts.bundlePurchased
      expect(typeof v, lang).toBe('string')
      expect(v.length, lang).toBeGreaterThan(10)
    }
  })

  it('no embedded checkout is left: no publishable key, no Stripe.js, no modal', () => {
    expect(SETTINGS_JS).not.toMatch(/pk_live_|STRIPE_PUBLISHABLE_KEY|initEmbeddedCheckout|getStripe|embedded: true|openCheckoutModal|appliedPromoCode/)
    expect(SETTINGS_HTML).not.toMatch(/js\.stripe\.com|id="checkout-modal"|checkout-promo-code/)
    expect(read('app/settings.css')).not.toMatch(/\.checkout-modal|\.promo-input/)
    expect(SETTINGS_HTML).toContain('settings.js?v=13"')
  })
})

// ── Portal and cancel ───────────────────────────────────────────────────────────────────────────

describe('create-portal-session and cancel-subscription', () => {
  const portal = read('supabase/functions/create-portal-session/index.ts')
  const cancel = read('supabase/functions/cancel-subscription/index.ts')
  const tail = (src) => src.slice(src.lastIndexOf('} catch (error) {'))

  it('a failure reaches the browser as a plain message, never as Stripe wrote it', () => {
    for (const src of [portal, cancel]) {
      expect(tail(src)).not.toMatch(/error\.message/)
      expect(tail(src)).toContain("code: 'billing_unavailable'")
      expect(tail(src)).toContain('status: 500')
    }
    expect(tail(portal)).toContain("console.error('Error creating portal session:', error)")
    expect(tail(cancel)).toContain("console.error('Error managing subscription:', error)")
  })

  it('portal: an old-account customer gets "No billing account yet", anything else still throws', () => {
    expect(portal).toMatch(/import \{ isMissingInStripe, safeReturnUrl \} from '\.\.\/_shared\/checkout-rules\.ts'/)
    const at = portal.indexOf('stripe.billingPortal.sessions.create(')
    const handler = portal.slice(at, portal.indexOf('return new Response(\n      JSON.stringify({ url: session.url })'))
    expect(handler).toMatch(/if \(!isMissingInStripe\(err\)\) throw err/)
    expect(handler).toContain("error: 'No billing account yet. Choose a plan first.', code: 'no_billing_account'")
    expect(handler).toContain('status: 400')
  })

  it('portal: the return URL stays on our own site', () => {
    expect(portal).toMatch(/return_url: safeReturnUrl\(returnUrl, allowedOrigins, `\$\{origin\}\/app\/settings\.html`\)/)
    expect(portal).not.toMatch(/return_url: returnUrl \|\|/)
    expect(portal).toMatch(/const origin = allowedOrigins\.includes\(requestOrigin\) \? requestOrigin : 'https:\/\/royaltyapp\.ai'/)
  })

  it('cancel: an old-account subscription is "No active subscription found", not a 500', () => {
    expect(cancel).toMatch(/import \{ isMissingInStripe \} from '\.\.\/_shared\/checkout-rules\.ts'/)
    const at = cancel.indexOf('subscription = await stripe.subscriptions.retrieve(org.stripe_subscription_id)')
    expect(at).toBeGreaterThan(0)
    const after = cancel.slice(at, at + 400)
    expect(after).toMatch(/if \(!isMissingInStripe\(err\)\) throw err/)
    expect(after).toContain("JSON.stringify({ error: 'No active subscription found' })")
  })

  it('gateway JWT settings are unchanged (portal checks JWT at the gateway; cancel checks it itself)', () => {
    const cfg = read('supabase/config.toml')
    expect(cfg).toMatch(/\[functions\.create-portal-session\]\s*\nenabled = true\s*\nverify_jwt = true/)
    expect(cfg).toMatch(/\[functions\.cancel-subscription\]\s*\nverify_jwt = false/)
    expect(cfg).toMatch(/\[functions\.stripe-webhook\]\s*\nenabled = true\s*\nverify_jwt = false/)
    expect(cancel).toMatch(/supabase\.auth\.getUser\(token\)/)
  })
})

// ── Starter automations ─────────────────────────────────────────────────────────────────────────

// Jay chose to remove them (2026-11-26). Both seeders wrote org-level rows to `automations`: every
// insert failed with 42703 (no trigger_type column) since a1eb716, the insert policy wants a project,
// and the Automations page lists only rows joined to a project, while the engine runs from
// automation_definitions. A row from them would never have been seen or run.
describe('the starter-automation seeders are gone', () => {
  const DASH = read('app/dashboard.js')
  const INTEL = read('app/intelligence.js')

  it('dashboard no longer seeds automations when it auto-creates an app; rewards still seeded', () => {
    expect(DASH).not.toMatch(/seedStarterAutomations/)
    expect(DASH).not.toMatch(/from\('automations'\)/)
    expect(DASH).toMatch(/seedDefaultRewards\(newApp\.id\)\.catch/)
  })

  it('intelligence no longer writes onboarding picks to automations; the app is still created', () => {
    expect(INTEL).not.toMatch(/createAutomationsFromSelectedPlans/)
    expect(INTEL).not.toMatch(/from\('automations'\)\.insert/)
    expect(INTEL).toMatch(/appCreationResult = await createLoyaltyAppFromOnboarding\(\)/)
  })

  it('no app code writes a trigger_type column to automations', () => {
    for (const f of fs.readdirSync(path.join(ROOT, 'app')).filter((n) => n.endsWith('.js'))) {
      const src = read(`app/${f}`)
      for (const m of src.matchAll(/from\('automations'\)\s*\.insert\(([\s\S]{0,600})/g)) {
        expect(m[1].split('settings')[0], f).not.toMatch(/\btrigger_type:/)
      }
    }
  })

  it('returning visitors get the new files', () => {
    expect(read('app/dashboard.html')).toContain('dashboard.js?v=31"')
    expect(read('app/intelligence.html')).toContain('intelligence.js?v=17"')
  })
})
