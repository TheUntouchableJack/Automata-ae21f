/**
 * Plan smooth-pondering-quill, Round B (2026-11-30): make "autonomous" true.
 *
 * Before:
 *  - automation-engine had never executed anything: its cron and triggers sent a key that isn't set,
 *    the gateway (verify_jwt) refused them; its cron never evaluated win-back conditions; nothing
 *    sent the queued messages. The win-back email promised 50 points nothing gave, a template's
 *    English fallback was fetched and ignored, and stored "\n" would have shown as text.
 *  - The Automations switch updated the shared system template, which RLS refuses silently.
 *  - Free could send no email at all; the Intelligence "Autonomous" toggle only set localStorage.
 *  - The landing marked Birthday and Tier Motivation "Auto-Enabled": nothing runs them.
 * Database behaviour is in the bench (pglite/run-b.mjs); these pin the code and the pages.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  engineCallAllowed, bearerOf, lastVisitCutoff, offerPoints, channelAllowed, normalizeTemplateText, MAX_OFFER_POINTS,
} from '../supabase/functions/_shared/automation-rules.ts'
import { FREE } from '../supabase/functions/_shared/plan-limits.ts'

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
function slice(src, start, end) {
  const i = src.indexOf(start)
  expect(i, `start marker: ${start}`).toBeGreaterThan(-1)
  const j = src.indexOf(end, i + start.length)
  expect(j, `end marker: ${end}`).toBeGreaterThan(i)
  return src.slice(i, j)
}

describe('B: the engine may be called by the clock, events still need the key', () => {
  it('clock modes run for any caller', () => {
    expect(engineCallAllowed('cron', null, 'svc')).toBe(true)
    expect(engineCallAllowed(undefined, null, 'svc')).toBe(true)
    expect(engineCallAllowed('schedule', null, 'svc')).toBe(true)
  })
  it('event calls need exactly the service-role key', () => {
    expect(engineCallAllowed('event', null, 'svc')).toBe(false)
    expect(engineCallAllowed('event', 'anon-key', 'svc')).toBe(false)
    expect(engineCallAllowed('event', 'svc', 'svc')).toBe(true)
    expect(engineCallAllowed('event', 'svc', undefined)).toBe(false)
  })
  it('reads the bearer, and the unset key the old triggers send is no bearer', () => {
    expect(bearerOf('Bearer abc')).toBe('abc')
    expect(bearerOf('bearer  abc ')).toBe('abc')
    expect(bearerOf('Bearer null')).toBe(null)
    expect(bearerOf(null)).toBe(null)
    expect(bearerOf('Basic abc')).toBe(null)
  })
  it('the engine checks the caller before any work, and its gateway check is off', () => {
    const src = read('supabase/functions/automation-engine/index.ts')
    const handler = src.slice(src.indexOf('Deno.serve('))
    const check = handler.indexOf("if (!engineCallAllowed(triggerType, bearerOf(req.headers.get('Authorization')), supabaseServiceKey)) {")
    expect(check).toBeGreaterThan(-1)
    expect(check).toBeLessThan(handler.indexOf("if (triggerType === 'event') {"))
    expect(slice(handler, 'if (!engineCallAllowed(', '}\n')).toBeTruthy()
    expect(handler.slice(check, check + 400)).toMatch(/status: 401/)
    expect(read('supabase/config.toml')).toMatch(/\[functions\.automation-engine\]\n(#[^\n]*\n)*verify_jwt = false\n/)
  })
})

describe('B: win-back runs from the clock', () => {
  const now = new Date('2026-11-30T09:00:00Z')
  it('the cutoff is N days before now; no condition, no clock run', () => {
    expect(lastVisitCutoff({ days_since_visit: 14 }, now)).toBe('2026-11-16T09:00:00.000Z')
    expect(lastVisitCutoff({ days_since_visit: 0 }, now)).toBe(null)
    expect(lastVisitCutoff({ tier: 'gold' }, now)).toBe(null)
    expect(lastVisitCutoff(null, now)).toBe(null)
  })
  it('the cron mode evaluates condition automations: own rows only, members who visited and lapsed', () => {
    const src = read('supabase/functions/automation-engine/index.ts')
    const fn = slice(src, 'async function processConditionTriggers(', 'async function processPendingExecutions(')
    expect(fn).toMatch(/\.eq\('trigger_type', 'condition'\)/)
    expect(fn).toMatch(/\.not\('organization_id', 'is', null\)/)
    expect(fn).toMatch(/\.not\('app_id', 'is', null\)/)
    expect(fn).toMatch(/\.eq\('app_id', automation\.app_id\)/)
    expect(fn).toMatch(/\.not\('last_visit_at', 'is', null\)/)
    expect(fn).toMatch(/\.lte\('last_visit_at', cutoff\)/)
    expect(fn).toMatch(/if \(!await shouldFireAutomation\(supabase, automation, member\.id\)\) continue/)
    const cron = slice(src, '// Cron mode: process all scheduled types', 'result.birthday = birthdayStats')
    expect(cron).toMatch(/const conditionStats = await processConditionTriggers\(supabase\)/)
  })
})

describe('B: the win-back email keeps its promise', () => {
  it('offer points: only when the message makes an offer, capped', () => {
    expect(offerPoints({ include_offer: true, bonus_points: 50 })).toBe(50)
    expect(offerPoints({ include_bonus: true, bonus_points: 100 })).toBe(100)
    expect(offerPoints({ bonus_points: 50 })).toBe(0)
    expect(offerPoints({ include_offer: true, bonus_points: 0 })).toBe(0)
    expect(offerPoints({ include_offer: true, bonus_points: 99999 })).toBe(MAX_OFFER_POINTS)
    expect(offerPoints({ include_offer: true, bonus_points: 'x' })).toBe(0)
    expect(offerPoints(null)).toBe(0)
  })
  it('opted-out members: same default as message-sender', () => {
    expect(channelAllowed(null, 'email')).toBe(true)
    expect(channelAllowed(null, 'sms')).toBe(false)
    expect(channelAllowed({ email: false }, 'email')).toBe(false)
  })
  it('stored "\\n" becomes a line break', () => {
    expect(normalizeTemplateText('Hi {{name}},\\n\\nWe miss you')).toBe('Hi {{name}},\n\nWe miss you')
    expect(normalizeTemplateText(null)).toBe(null)
  })
  it('executeSendMessage: English fallback used, points given before the message, a failed queue is a failure', () => {
    const src = read('supabase/functions/automation-engine/index.ts')
    const fn = slice(src, 'async function executeSendMessage(', 'async function executeAwardPoints(')
    expect(fn).toMatch(/const finalTemplate = template \|\| fallbackTemplate/)
    expect(fn).toMatch(/fallbackTemplate = fallback/)
    expect(fn).toMatch(/const body = interpolate\(normalizeTemplateText\(finalTemplate\?\.body\)\)/)
    const award = fn.indexOf("supabase.rpc('award_points'")
    const queue = fn.indexOf(".from('app_message_batches')")
    expect(award).toBeGreaterThan(-1)
    expect(award).toBeLessThan(queue)
    expect(fn).toMatch(/if \(awardError\) throw new Error/)
    expect(fn).toMatch(/throw new Error\(`Message not queued: \$\{error\.message\}`\)/)
    expect(fn).not.toMatch(/Message batch creation \(stub\)/)
  })
})

describe('B3: Free sends a taste', () => {
  it('Free: 50 emails, no SMS, everywhere', () => {
    expect(FREE.emails_monthly).toBe(50)
    expect(FREE.sms_monthly).toBe(0)
    window.eval(read('app/plan-limits.js'))
    expect(window.PLAN_LIMITS.free.emails_monthly).toBe(50)
    for (const lang of ['en', 'es', 'fr', 'de', 'it', 'pt', 'zh', 'ar']) {
      expect(JSON.parse(read(`i18n/${lang}.json`)).pricing.free.f5, lang).toMatch(/50/)
    }
    expect(read('index.html')).toMatch(/data-i18n="pricing\.free\.f5">50 emails\/mo</)
    expect(read('pricing.html')).toMatch(/data-i18n="pricing\.free\.f5">50 emails\/mo</)
    expect(read('app/upgrade.html')).toMatch(/<li>50 emails\/mo<\/li>/)
  })
  it('the limit message for a Free org names its 50 and the next step', () => {
    window.eval(read('app/plan-limits.js'))
    const m = window.eval('getLimitMessage')('emails_monthly', 50, { plan_type: 'free' })
    expect(m).toBe("You've used your 50 free emails this month. Starter ($19.99/mo) sends 1,000.")
  })
})

describe('B2: the Automations switch saves', () => {
  const ORG = { id: 'org-1', name: 'Cafe' }
  const TEMPLATE = { id: 't-wb', organization_id: null, app_id: null, is_template: true, template_key: 'win_back_30', name: 'Win-Back Offer', is_enabled: false, automation_executions: [] }
  // A system template switched on globally must still read as off for an org (it isn't the org's).
  const TEMPLATE2 = { id: 't-bd', organization_id: null, app_id: null, is_template: true, template_key: 'birthday_reward', name: 'Birthday', is_enabled: true, automation_executions: [] }
  const OWN = { id: 'o-wb', organization_id: 'org-1', app_id: 'app-1', is_template: false, template_key: 'win_back_30', name: 'Win-Back Offer', is_enabled: false, automation_executions: [] }

  let rpc, toast, rendered
  function load(rows, rpcResult) {
    rpc = vi.fn(async () => rpcResult)
    toast = vi.fn()
    rendered = 0
    const builder = (table) => {
      const b = {
        select: () => b, eq: () => b, is: () => b, order: () => b, or: () => b,
        limit: async () => table === 'customer_apps' ? { data: [{ id: 'app-1' }], error: null } : { data: rows, error: null },
      }
      return b
    }
    window.supabase = { from: builder, rpc }
    window.showToast = toast
    window.eval(read('app/automations-lifecycle.js') + `
      ;window.__lc = {
        set: (org) => { currentOrganization = org },
        load: () => loadLifecycleAutomations(),
        list: () => lifecycleAutomations,
        toggle: (id, on) => toggleLifecycleAutomation(id, on),
        app: () => automationsLifecycleAppId,
      };`)
  }
  beforeEach(() => {
    window.eval(`
      var currentOrganization = null; var lifecycleAutomations = [];
      function updateCounts() {} function renderAutomations() { window.__rendered = (window.__rendered || 0) + 1 }
      function escapeHtml(s) { return s }`)
    window.__rendered = 0
  })

  it("the org's own row shadows its template; other templates show off", async () => {
    load([OWN, TEMPLATE, TEMPLATE2], { data: null, error: null })
    window.__lc.set(ORG)
    await window.__lc.load()
    const list = window.__lc.list()
    expect(list.map((a) => a.id).sort()).toEqual(['o-wb', 't-bd'])
    expect(list.find((a) => a.id === 't-bd').is_enabled).toBe(false)
    expect(window.__lc.app()).toBe('app-1')
  })

  it('switching a template on calls set_app_automation for the app and shows what the server saved', async () => {
    load([TEMPLATE], { data: { id: 'new-row', is_enabled: true }, error: null })
    window.__lc.set(ORG)
    await window.__lc.load()
    await window.__lc.toggle('t-wb', true)
    expect(rpc).toHaveBeenCalledWith('set_app_automation', { p_app_id: 'app-1', p_template_key: 'win_back_30', p_enabled: true })
    const a = window.__lc.list()[0]
    expect(a.id).toBe('new-row')
    expect(a.is_enabled).toBe(true)
    expect(a.organization_id).toBe('org-1')
    expect(toast).not.toHaveBeenCalled()
  })

  it('a refused save puts the switch back and says so', async () => {
    load([TEMPLATE], { data: null, error: { message: 'not allowed', code: '42501' } })
    window.__lc.set(ORG)
    await window.__lc.load()
    await window.__lc.toggle('t-wb', true)
    expect(window.__lc.list()[0].is_enabled).toBe(false)
    expect(toast).toHaveBeenCalledWith('Could not save that switch. Please try again.', 'error')
    expect(window.__rendered).toBeGreaterThan(0)
  })

  it('never writes the shared template row', () => {
    const src = read('app/automations-lifecycle.js')
    const fn = slice(src, 'async function toggleLifecycleAutomation(', 'window.toggleLifecycleAutomation')
    expect(fn).toMatch(/\.eq\('organization_id', currentOrganization\.id\)/)
    expect(fn).not.toMatch(/\.update\(\{ is_enabled: enable, updated_at: new Date\(\)\.toISOString\(\) \}\)\s*\.eq\('id', id\);/)
  })
})

describe('B4: Autonomous Mode is the server switch', () => {
  const src = read('app/crown-dashboard.js')
  it('the mode comes from the server, not localStorage', () => {
    const init = slice(src, "// The mode is the org's server switch", 'restoreModeFromServer();')
    expect(init).toBeTruthy()
    expect(src).not.toMatch(/const savedMode = localStorage\.getItem\(MODE_STORAGE_KEY\)/)
    const restore = slice(src, 'async function restoreModeFromServer() {', 'async function switchMode(mode) {')
    expect(restore).toMatch(/if \(on && canUseAutonomousMode\(\)\)/)
    expect(restore).toMatch(/if \(on\) saveAutoExecute\(false\)/)
  })
  it('clicking a mode saves ai_auto_execute_enabled; a failed save reverts', async () => {
    const fns = slice(src, '    async function saveAutoExecute(on) {', '    function setupModeToggle() {')
    const calls = []
    let failNext = false
    const supa = {
      from: () => ({ update: (v) => ({ eq: async () => { calls.push(v); return failNext ? { error: { message: 'x' } } : { error: null } } }) }),
    }
    const toast = vi.fn()
    const make = new Function('supabase', 'currentOrg', 'modeState', 'setMode', 'showToast', 'readAutoExecute', 'canUseAutonomousMode',
      `${fns}; return { switchMode, saveAutoExecute };`)
    const state = { current: 'review' }
    const setMode = (m) => { state.current = m }
    const api = make(supa, { id: 'org-1' }, state, setMode, toast, async () => false, () => true)
    await api.switchMode('autonomous')
    expect(calls).toEqual([{ ai_auto_execute_enabled: true }])
    expect(state.current).toBe('autonomous')
    failNext = true
    await api.switchMode('review')
    expect(calls[1]).toEqual({ ai_auto_execute_enabled: false })
    expect(state.current).toBe('autonomous')
    expect(toast).toHaveBeenCalledWith('Could not save Autonomous Mode. Please try again.', 'error', 5000)
  })
  it('no browser countdown when switching to autonomous', () => {
    const setMode = slice(src, '    function setMode(mode) {', '    let currentFilter = ')
    const auto = slice(setMode, "if (crownMode === 'autonomous') {", '} else {')
    expect(auto).not.toMatch(/startCountdownTimer\(\)/)
  })
  it('the badge and the fallback say Growth, not Pro', () => {
    expect(read('app/intelligence.html')).toMatch(/id="mode-pro-badge" style="display: none;">Growth</)
    expect(src).not.toMatch(/Autonomous Mode is available on Pro \(\$299\/mo\)/)
  })
})

describe('B: the landing only says Auto-Enabled where it is true', () => {
  const html = read('index.html')
  const badgeFor = (titleKey) => {
    const i = html.indexOf(`data-i18n="${titleKey}"`)
    expect(i).toBeGreaterThan(-1)
    const cardStart = html.lastIndexOf('<div class="template-card-preview">', i)
    return html.slice(cardStart, i).includes('templates.autoEnabled')
  }
  it('Win-Back and Streak Bonuses keep the badge', () => {
    expect(badgeFor('templates.winBack.title')).toBe(true)
    expect(badgeFor('templates.streakBonuses.title')).toBe(true)
  })
  it('Tier Motivation does not carry it ("50 points from Gold" is not built)', () => {
    expect(badgeFor('templates.tierMotivation.title')).toBe(false)
  })
  it('Birthday carries it again since Round D (birthdays collected, birthday email ON for new apps, tested live)', () => {
    expect(badgeFor('templates.birthday.title')).toBe(true)
    expect(html).not.toMatch(/birthday coming up/)
  })
})
