/**
 * Plan create-the-plan-calm-liskov, Round D (2026-11-30): welcome, tier and birthday emails; a first week.
 *
 * Before:
 *  - Member events never reached automation-engine (the HTTP triggers send an unset key), so the welcome
 *    and tier emails never existed in practice. join_app and award_points already write app_events.
 *  - No birthday was collected; the engine's birthday code read a column that doesn't exist, and found
 *    members through the org's app with .single() (an org with two apps read every app's members).
 *  - The tier template went by push (nothing sends push) and its {{new_tier}} / {{tier_benefits}} were
 *    never filled.
 *  - A new owner with no customers saw an empty dashboard.
 * Database behaviour is in the bench (pglite/run-d.mjs); these pin the code and the pages.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  engineCallAllowed, eventTrigger, tierRank, tierDisplayName, tierBenefitsText, TIER_BENEFITS_FALLBACK,
  birthdayToday, validBirthday, EVENT_MAX_AGE_HOURS,
} from '../supabase/functions/_shared/automation-rules.ts'

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
function slice(src, start, end) {
  const i = src.indexOf(start)
  expect(i, `start marker: ${start}`).toBeGreaterThan(-1)
  const j = src.indexOf(end, i + start.length)
  expect(j, `end marker: ${end}`).toBeGreaterThan(i)
  return src.slice(i, j)
}

const ENGINE = read('supabase/functions/automation-engine/index.ts')
const MIGRATION = read('supabase/migrations/20261130000005_events_birthdays.sql')
const NOW = new Date('2026-11-30T16:00:00Z')

describe('D2: app_events rows become engine events', () => {
  const row = (event_type, event_data, extra = {}) => ({
    id: 'e1', app_id: 'app-1', organization_id: 'org-1', member_id: 'm-1', event_type, event_data,
    created_at: '2026-11-30T15:58:00Z', ...extra,
  })

  it('member_joined → member_joined, data kept', () => {
    expect(eventTrigger(row('member_joined', { first_name: 'Ana', welcome_points: 50 }), NOW)).toEqual({
      event_name: 'member_joined', app_id: 'app-1', organization_id: 'org-1', member_id: 'm-1',
      event_data: { first_name: 'Ana', welcome_points: 50 },
    })
  })

  it('tier_upgrade → tier_changed {direction: up}, only when the new tier ranks higher', () => {
    expect(eventTrigger(row('tier_upgrade', { old_tier: 'bronze', new_tier: 'silver' }), NOW)).toEqual({
      event_name: 'tier_changed', app_id: 'app-1', organization_id: 'org-1', member_id: 'm-1',
      event_data: { old_tier: 'bronze', new_tier: 'silver', direction: 'up' },
    })
    expect(eventTrigger(row('tier_upgrade', { old_tier: 'silver', new_tier: 'platinum' }), NOW).event_data.direction).toBe('up')
    // award_points writes 'tier_upgrade' on ANY change with positive points: a member set above their
    // balance "upgrades" downwards. No congratulations for that.
    expect(eventTrigger(row('tier_upgrade', { old_tier: 'gold', new_tier: 'silver' }), NOW)).toBe(null)
    expect(eventTrigger(row('tier_upgrade', { old_tier: 'silver', new_tier: 'silver' }), NOW)).toBe(null)
    expect(eventTrigger(row('tier_upgrade', { old_tier: 'bronze', new_tier: 'diamond' }), NOW)).toBe(null)
    expect(eventTrigger(row('tier_upgrade', null), NOW)).toBe(null)
  })

  it('an unknown old tier still counts as up to a known one; case does not matter', () => {
    expect(eventTrigger(row('tier_upgrade', { old_tier: null, new_tier: 'Silver' }), NOW).event_name).toBe('tier_changed')
    expect(tierRank('GOLD')).toBe(2)
    expect(tierRank('vip')).toBe(-1)
  })

  it('skipped: other event types, no member, no app, older than 48 hours', () => {
    expect(eventTrigger(row('visit', {}), NOW)).toBe(null)
    expect(eventTrigger(row('member_joined', {}, { member_id: null }), NOW)).toBe(null)
    expect(eventTrigger(row('member_joined', {}, { app_id: null }), NOW)).toBe(null)
    expect(EVENT_MAX_AGE_HOURS).toBe(48)
    expect(eventTrigger(row('member_joined', {}, { created_at: '2026-11-28T15:59:00Z' }), NOW)).toBe(null)
    expect(eventTrigger(row('member_joined', {}, { created_at: '2026-11-28T16:01:00Z' }), NOW)).not.toBe(null)
    expect(eventTrigger(null, NOW)).toBe(null)
  })

  it("'events' mode is a clock mode (any caller); a single 'event' still needs the key", () => {
    expect(engineCallAllowed('events', null, 'svc')).toBe(true)
    expect(engineCallAllowed('event', null, 'svc')).toBe(false)
    expect(engineCallAllowed('event', 'svc', 'svc')).toBe(true)
  })

  it('events mode claims 50 at most, then runs each through processEvent', () => {
    const handler = slice(ENGINE, "} else if (triggerType === 'events') {", "} else if (triggerType === 'schedule') {")
    expect(handler).toMatch(/result\.events = await drainEvents\(supabase\)/)
    const drain = slice(ENGINE, 'async function drainEvents(', '// MAIN HANDLER')
    expect(drain).toMatch(/supabase\.rpc\('claim_automation_events', \{ p_limit: 50 \}\)/)
    expect(drain).toMatch(/const ev = eventTrigger\(row, now\)/)
    expect(drain).toMatch(/await processEvent\(supabase, \{/)
    // A failed claim is a failed run (500), not a quiet success.
    expect(drain).toMatch(/throw new Error\('claim failed'\)/)
    // The HTTP event path runs the same code.
    const single = slice(ENGINE, "if (triggerType === 'event') {", "} else if (triggerType === 'events') {")
    expect(single).toMatch(/await processEvent\(supabase, \{/)
  })

  it("an app's automations only fire for that app's members; system templates never run", () => {
    const find = slice(ENGINE, 'async function findMatchingAutomations(', 'async function shouldFireAutomation(')
    expect(find).toMatch(/query = query\.eq\('organization_id', organization_id\)/)
    expect(find).toMatch(/query = query\.eq\('app_id', app_id\)/)
    expect(find).not.toMatch(/organization_id\.is\.null/)
    expect(find).not.toMatch(/app_id\.is\.null/)
    const pe = slice(ENGINE, 'async function processEvent(', 'async function drainEvents(')
    expect(pe).toMatch(/\.is\('deleted_at', null\)/)
    expect(pe).toMatch(/\(member as unknown as Member\)\.app_id !== trigger\.app_id/)
    expect(pe).toMatch(/if \(\(automation\.action_config\?\.channel as string\) === 'email' && !m\.email\) continue/)
  })
})

describe('D2: the tier email says the tier and what it unlocks', () => {
  const NESTED = { tier_thresholds: { silver: { name: 'Regular', points: 500 }, gold: { name: 'Insider', points: 1500 } } }
  const FLAT = { tier_thresholds: { silver: 500, gold: 1500 } }

  it("the app's own name for the tier, else capitalised", () => {
    expect(tierDisplayName('silver', NESTED)).toBe('Regular')
    expect(tierDisplayName('silver', FLAT)).toBe('Silver')
    expect(tierDisplayName('platinum', NESTED)).toBe('Platinum')
    expect(tierDisplayName('gold', null)).toBe('Gold')
    expect(tierDisplayName('', null)).toBe('Member')
  })

  it("benefits: the owner's words first, then the rewards this tier unlocks, then a true line", () => {
    expect(tierBenefitsText('silver', { tier_benefits: { silver: 'Free refills' } }, [])).toBe('Free refills')
    expect(tierBenefitsText('gold', { tier_benefits: { gold: ['Free refills', 'Skip the line'] } }, [])).toBe('- Free refills\n- Skip the line')
    const rewards = [
      { name: 'Free latte', tier_required: 'silver' },
      { name: 'Gold mug', tier_required: 'gold' },
      { name: 'Cookie', tier_required: 'bronze' },
      { name: '', tier_required: 'silver' },
    ]
    expect(tierBenefitsText('silver', FLAT, rewards)).toBe('- Free latte (Silver)')
    expect(tierBenefitsText('gold', NESTED, rewards)).toBe('- Free latte (Regular)\n- Gold mug (Insider)')
    expect(tierBenefitsText('silver', FLAT, [])).toBe(TIER_BENEFITS_FALLBACK)
    // Tiers pay no multiplier in check_in: the fallback must not promise bigger rewards per visit.
    expect(TIER_BENEFITS_FALLBACK).not.toMatch(/bigger|multiplier|\dx/i)
  })

  it('executeSendMessage fills {{new_tier}} from the event and {{tier_benefits}} from the app', () => {
    const fn = slice(ENGINE, 'async function executeSendMessage(', 'async function executeAwardPoints(')
    expect(fn).toMatch(/const tierKey = String\(eventData\?\.new_tier \|\| member\.tier \|\| ''\)/)
    expect(fn).toMatch(/\.replace\(\/\\\{\\\{new_tier\\\}\\\}\/g, newTier \|\| member\.tier \|\| 'Member'\)/)
    expect(fn).toMatch(/\.replace\(\/\\\{\\\{tier_benefits\\\}\\\}\/g, tierBenefits\)/)
    expect(fn).toMatch(/\.not\('tier_required', 'is', null\)/)
    // The trigger context reaches it, also for a delayed execution.
    expect(ENGINE).toMatch(/await processExecution\(supabase, executionId, automation, member, triggerContext\)/)
    expect(ENGINE).toMatch(/await processExecution\(supabase, exec\.id, automation, member as Member, exec\.trigger_context/)
    expect(ENGINE).toMatch(/result = await executeSendMessage\(supabase, automation, member, triggerContext\)/)
  })
})

describe('D3: birthdays', () => {
  it("today's birthdays in UTC; Feb 29 on Feb 28 in other years", () => {
    expect(birthdayToday(new Date('2026-11-30T09:00:00Z'))).toEqual({ month: 11, days: [30] })
    expect(birthdayToday(new Date('2027-02-28T09:00:00Z'))).toEqual({ month: 2, days: [28, 29] })
    expect(birthdayToday(new Date('2028-02-28T09:00:00Z'))).toEqual({ month: 2, days: [28] })
    expect(birthdayToday(new Date('2028-02-29T09:00:00Z'))).toEqual({ month: 2, days: [29] })
    expect(birthdayToday(new Date('2100-02-28T09:00:00Z'))).toEqual({ month: 2, days: [28, 29] })
    expect(birthdayToday(new Date('2000-02-28T09:00:00Z'))).toEqual({ month: 2, days: [28] })
    expect(birthdayToday(new Date('2027-03-01T00:30:00Z'))).toEqual({ month: 3, days: [1] })
  })

  it('valid dates only, Feb 29 allowed; both empty clears', () => {
    expect(validBirthday(2, 29)).toBe(true)
    expect(validBirthday(2, 30)).toBe(false)
    expect(validBirthday(4, 31)).toBe(false)
    expect(validBirthday(12, 31)).toBe(true)
    expect(validBirthday(13, 1)).toBe(false)
    expect(validBirthday(0, 1)).toBe(false)
    expect(validBirthday(1, 0)).toBe(false)
    expect(validBirthday(1.5, 2)).toBe(false)
    expect(validBirthday(null, null)).toBe(true)
    expect(validBirthday(3, null)).toBe(false)
  })

  it("the engine finds birthdays in the automation's own app, never through the org", () => {
    const fn = slice(ENGINE, 'async function processScheduledTriggers(', 'async function processConditionTriggers(')
    expect(fn).toMatch(/if \(!automation\.app_id\) continue/)
    expect(fn).toMatch(/\.eq\('app_id', automation\.app_id\)/)
    expect(fn).not.toMatch(/\.from\('customer_apps'\)/)
    expect(fn).not.toMatch(/birth_date/)
    expect(fn).toMatch(/const b = birthdayToday\(today\)/)
    expect(fn).toMatch(/\.eq\('birth_month', b\.month\)\.in\('birth_day', b\.days\)/)
    expect(fn).toMatch(/memberQuery = memberQuery\.not\('email', 'is', null\)/)
  })

  it('the migration: one birthday a year, tier by email, four ON for new apps, three OFF for existing', () => {
    expect(MIGRATION).toMatch(/CASE WHEN t\.template_key = 'birthday_reward' THEN 300 ELSE t\.max_frequency_days END/)
    expect(MIGRATION).toMatch(/CASE WHEN t\.template_key = 'tier_upgrade' THEN t\.action_config \|\| '\{"channel": "email"\}'::jsonb/)
    expect(MIGRATION).toMatch(/ARRAY\['win_back_30', 'welcome_message', 'tier_upgrade', 'birthday_reward'\]/)
    expect(MIGRATION).toMatch(/PERFORM copy_automation_template\(NEW\.id, v_key, TRUE\)/)
    expect(MIGRATION).toMatch(/SELECT copy_automation_template\(ca\.id, k\.key, FALSE\)/)
    expect(MIGRATION).toMatch(/UPDATE app_events\s+SET processed = TRUE, processed_at = NOW\(\)\s+WHERE event_type IN \('member_joined', 'tier_upgrade'\) AND processed IS NOT TRUE;/)
    expect(MIGRATION).toMatch(/REVOKE ALL ON FUNCTION public\.claim_automation_events\(INTEGER\) FROM PUBLIC, anon, authenticated;/)
    expect(MIGRATION).toMatch(/REVOKE ALL ON FUNCTION public\.member_set_birthday\(UUID, INTEGER, INTEGER\) FROM PUBLIC, anon;/)
    expect(MIGRATION).toMatch(/REVOKE ALL ON FUNCTION public\.member_get_birthday\(UUID\) FROM PUBLIC, anon;/)
    // The drain job costs no invocation when nothing waits.
    const job = slice(MIGRATION, "'drain-automation-events',", '$$\n);')
    expect(job).toMatch(/'\*\/2 \* \* \* \*'/)
    expect(job).toMatch(/body := '\{"type":"events"\}'::jsonb/)
    expect(job).toMatch(/WHERE EXISTS \(/)
    expect(job).not.toMatch(/service_role_key/)
  })
})

describe('D3: Edit Profile has a Birthday', () => {
  const APP = read('customer-app/app.html')
  const BLOCK = slice(APP, '// ===== Birthday (month + day) =====', "document.getElementById('edit-birth-month')?.addEventListener")
  const markup = slice(APP, '<!-- Profile Form -->', '<!-- Actions -->')

  function load(rpc) {
    document.body.innerHTML = markup
    return new Function('supabaseClient', 'currentApp', `${BLOCK}; return { fillBirthDays, showBirthday, loadBirthday, birthdayChange, birthdayMaxDay };`)(
      { rpc }, { id: 'app-1' })
  }

  it('month + day selects, optional, said what it is for', () => {
    expect(markup).toMatch(/<select id="edit-birth-month" aria-label="Birthday month">/)
    expect(markup).toMatch(/<select id="edit-birth-day" aria-label="Birthday day">/)
    expect(markup).toMatch(/optional, for a birthday treat/)
    expect(markup.match(/<option value="\d+">/g).length).toBe(12)
  })

  it('days follow the month (Feb 29 allowed) and keep a still-valid day', () => {
    const b = load(vi.fn())
    b.fillBirthDays('2', '29')
    const day = document.getElementById('edit-birth-day')
    expect(day.options.length).toBe(30) // "Day" + 29
    expect(day.value).toBe('29')
    b.fillBirthDays('4')
    expect(day.options.length).toBe(31)
    expect(day.value).toBe('29')
    b.fillBirthDays('4', '31')
    expect(day.value).toBe('')
  })

  it('loads the saved birthday with member_get_birthday', async () => {
    const rpc = vi.fn(async () => ({ data: { month: 7, day: 4 }, error: null }))
    const b = load(rpc)
    await b.loadBirthday()
    expect(rpc).toHaveBeenCalledWith('member_get_birthday', { p_app_id: 'app-1' })
    expect(document.getElementById('edit-birth-month').value).toBe('7')
    expect(document.getElementById('edit-birth-day').value).toBe('4')
    expect(b.birthdayChange()).toBe(null) // unchanged: nothing to save
    document.getElementById('edit-birth-month').value = ''
    document.getElementById('edit-birth-day').value = ''
    expect(b.birthdayChange()).toEqual({ month: null, day: null }) // cleared
  })

  it('a half-filled birthday stops the save', async () => {
    const b = load(vi.fn(async () => ({ data: { month: null, day: null }, error: null })))
    await b.loadBirthday()
    document.getElementById('edit-birth-month').value = '3'
    b.fillBirthDays('3')
    expect(() => b.birthdayChange()).toThrow('Pick both a month and a day for your birthday.')
    document.getElementById('edit-birth-day').value = '9'
    expect(b.birthdayChange()).toEqual({ month: 3, day: 9 })
  })

  it('saveProfile checks it first and saves it with member_set_birthday after the profile', () => {
    const save = slice(APP, 'async function saveProfile() {', "// Close edit profile modal on backdrop click")
    const check = save.indexOf('const birthday = birthdayChange();')
    const profile = save.indexOf("supabaseClient.rpc('member_update_profile'")
    const bday = save.indexOf("supabaseClient.rpc('member_set_birthday'")
    expect(check).toBeGreaterThan(-1)
    expect(check).toBeLessThan(profile)
    expect(profile).toBeLessThan(bday)
    expect(save).toMatch(/if \(!bd\?\.success\) throw new Error/)
    // The 12 member RPCs keep their signatures: member_update_profile still gets exactly these four.
    expect(save).toMatch(/p_app_id: currentApp\.id,\s+p_first_name: [^\n]+\n\s+p_last_name: [^\n]+\n\s+p_phone: phoneFormatted\n\s+\}\);/)
    expect(APP).toMatch(/loadBirthday\(\);\n\s+modal\.classList\.add\('active'\);/)
  })
})

describe('D4: a first week for owners with no customers', () => {
  const DASH = read('app/dashboard.js')
  const SIGNALS = slice(DASH, "// ===== The owner's numbers at the upgrade point (get_upgrade_signals) =====", '// ===== Draft state =====')
  const DRAFT = slice(DASH, '// ===== Draft state =====', '// The rewards customers will see once')
  const WEEK = slice(DASH, '// ===== Your first week (Round D) =====', '// ===== Preview QR Code =====')
  const HTML = read('app/dashboard.html')
  const SIG = {
    plan: 'free', lapsed_21d: 0, members: { current: 0, limit: 250 }, emails: { used: 0, limit: 50 },
    quota_blocked_30d: 0, winback_on: false, week: { messages_sent: 0, bonus_points: 0, came_back: 0 },
  }

  function dash({ supabase, org = { id: 'org-1' }, apps, app, user = { id: 'u-1' }, printPreviewQR = vi.fn() }) {
    return new Function('supabase', 'currentOrganization', 'allApps', 'currentApp', 'currentUser', 'printPreviewQR',
      `${SIGNALS}; ${DRAFT}; ${WEEK}; return { firstWeekState, renderFirstWeek, loadUpgradeSignals, firstWeekKey };`)(
      supabase, org, apps, app, user, printPreviewQR)
  }
  function mount() {
    document.body.innerHTML = HTML.slice(HTML.indexOf('<div class="member-cap-warning"'), HTML.indexOf('<!-- Primary Metrics Cards -->'))
  }
  function membersQuery(count) {
    const q = { select: vi.fn(() => q), in: vi.fn(() => q), eq: vi.fn(() => q), is: vi.fn(async () => ({ count, error: null })) }
    return q
  }
  beforeEach(() => { localStorage.clear() })

  it('the card sits after the upgrade signal and before the week panel', () => {
    const i = HTML.indexOf('id="upgrade-signal"'), j = HTML.indexOf('id="first-week"'), k = HTML.indexOf('id="royal-week"')
    expect(i).toBeGreaterThan(-1)
    expect(j).toBeGreaterThan(i)
    expect(k).toBeGreaterThan(j)
    // plan-offer and the cap warning stay together (tests/plan-offer.test.js).
    expect(HTML.indexOf('id="plan-offer"')).toBeLessThan(HTML.indexOf('id="member-cap-warning"'))
    expect(HTML.indexOf('id="member-cap-warning"')).toBeLessThan(i)
  })

  it('state: five steps from data; hidden when done, at 10+ customers or hidden by the owner', () => {
    const { firstWeekState } = dash({})
    const s = firstWeekState({ apps: [{ is_published: false }], signals: SIG, ownerJoined: false, signPrinted: false, hidden: false })
    expect(s.items.map(i => i.key)).toEqual(['publish', 'sign', 'join', 'five', 'winback'])
    expect(s.done).toBe(0)
    expect(s.published).toBe(false)
    const live = firstWeekState({ apps: [{ is_published: true }], signals: { ...SIG, winback_on: true, members: { current: 5 } }, ownerJoined: true, signPrinted: false })
    expect(live.items.filter(i => i.done).map(i => i.key)).toEqual(['publish', 'join', 'five', 'winback'])
    expect(firstWeekState({ apps: [{ is_published: true }], signals: { ...SIG, winback_on: true, members: { current: 5 } }, ownerJoined: true, signPrinted: true })).toBe(null)
    expect(firstWeekState({ apps: [], signals: { ...SIG, members: { current: 10 } } })).toBe(null)
    expect(firstWeekState({ apps: [], signals: { ...SIG, members: { current: 9 } } })).not.toBe(null)
    expect(firstWeekState({ apps: [], signals: SIG, hidden: true })).toBe(null)
    expect(firstWeekState({ apps: [], signals: null })).toBe(null)
  })

  it('loadUpgradeSignals renders it from the same RPC, and the owner who joined gets item 3 ticked', async () => {
    mount()
    const q = membersQuery(1)
    const supabase = { rpc: vi.fn(async () => ({ data: SIG, error: null })), from: vi.fn(() => q) }
    const apps = [{ id: 'app-1', slug: 'cafe', is_published: true }]
    await dash({ supabase, apps, app: apps[0] }).loadUpgradeSignals()
    await vi.waitFor(() => expect(document.getElementById('first-week').hidden).toBe(false))
    expect(supabase.from).toHaveBeenCalledWith('app_members')
    expect(q.in).toHaveBeenCalledWith('app_id', ['app-1'])
    expect(q.eq).toHaveBeenCalledWith('user_id', 'u-1')
    const items = [...document.querySelectorAll('#first-week-list li')]
    expect(items.map(li => li.dataset.step)).toEqual(['publish', 'sign', 'join', 'five', 'winback'])
    expect(items.map(li => li.classList.contains('is-done'))).toEqual([true, false, true, false, false])
    expect(document.getElementById('first-week-progress').textContent).toBe('2 of 5 done')
    const join = items[2].querySelector('a')
    expect(join).toBe(null) // done: no button
    const winback = items[4].querySelector('a')
    expect(winback.getAttribute('href')).toBe('/app/automations.html?view=lifecycle')
  })

  it('before publishing: publish goes to the builder; sign, join and 5 customers wait', async () => {
    mount()
    const apps = [{ id: 'app-9', slug: 'cafe', is_published: false }]
    await dash({ supabase: { from: () => membersQuery(0) }, apps, app: apps[0] }).renderFirstWeek(SIG)
    const items = [...document.querySelectorAll('#first-week-list li')]
    expect(items[0].querySelector('a').getAttribute('href')).toBe('/app/app-builder.html?id=app-9&review=1')
    for (const i of [1, 2, 3]) expect(items[i].querySelector('.first-week-wait').textContent).toBe('After you publish')
  })

  it('published: open the app in a new tab; printing the sign ticks it in this browser', async () => {
    mount()
    const apps = [{ id: 'app-1', slug: 'cafe', is_published: true }]
    const printPreviewQR = vi.fn()
    const d = dash({ supabase: { from: () => membersQuery(0) }, apps, app: apps[0], printPreviewQR })
    await d.renderFirstWeek(SIG)
    const join = document.querySelector('[data-step="join"] a')
    expect(join.getAttribute('href')).toBe('/a/cafe')
    expect(join.target).toBe('_blank')
    expect(join.rel).toBe('noopener')
    document.querySelector('[data-step="sign"] button').click()
    expect(printPreviewQR).toHaveBeenCalled()
    expect(localStorage.getItem(d.firstWeekKey('sign', 'org-1'))).toBe('1')
    await vi.waitFor(() => expect(document.querySelector('[data-step="sign"]').classList.contains('is-done')).toBe(true))
  })

  it('Hide hides it for this org', async () => {
    mount()
    const apps = [{ id: 'app-1', slug: 'cafe', is_published: true }]
    const d = dash({ supabase: { from: () => membersQuery(0) }, apps, app: apps[0] })
    await d.renderFirstWeek(SIG)
    document.getElementById('first-week-hide').click()
    expect(document.getElementById('first-week').hidden).toBe(true)
    expect(localStorage.getItem('royalty_first_week_hidden_org-1')).toBe('1')
    await d.renderFirstWeek(SIG)
    expect(document.getElementById('first-week').hidden).toBe(true)
  })

  it('the quiet week note under 5 customers says what Royal will do', async () => {
    mount()
    const supabase = { rpc: async () => ({ data: { ...SIG, winback_on: true }, error: null }), from: () => membersQuery(0) }
    await dash({ supabase, apps: [], app: null }).loadUpgradeSignals()
    expect(document.getElementById('royal-week-note').textContent).toBe(
      'Royal starts as customers join: a welcome email right away, Win-Back after 14 days away, a birthday treat on the day.')
    const more = { rpc: async () => ({ data: { ...SIG, winback_on: true, members: { current: 6 } }, error: null }), from: () => membersQuery(0) }
    await dash({ supabase: more, apps: [], app: null }).loadUpgradeSignals()
    expect(document.getElementById('royal-week-note').textContent).toBe('Quiet so far. Win-Back checks every morning for regulars away 14 days.')
  })

  it('wiring: called from loadUpgradeSignals (guarded), the pinned load order kept, cache-busted', () => {
    expect(SIGNALS).toMatch(/if \(typeof renderFirstWeek === 'function'\) renderFirstWeek\(data\);/)
    expect(DASH).toMatch(/loadMemberCapWarning\(\)\.then\(loadUpgradeSignals\);/)
    expect(DASH.indexOf('async function renderFirstWeek(')).toBeGreaterThan(DASH.indexOf('// ===== Draft state ====='))
    expect(HTML).toMatch(/dashboard\.js\?v=32/)
    expect(HTML).toMatch(/dashboard\.css\?v=3/)
  })

  it('all 8 languages have the first-week strings', () => {
    const keys = ['firstWeekTitle', 'firstWeekProgress', 'firstWeekHide', 'firstWeekPublish', 'firstWeekPublishCta',
      'firstWeekSign', 'firstWeekSignCta', 'firstWeekJoin', 'firstWeekJoinCta', 'firstWeekFive', 'firstWeekFiveCta',
      'firstWeekCopied', 'firstWeekWinback', 'firstWeekWinbackCta', 'firstWeekAfterPublish', 'firstWeekDone', 'weekQuietNew']
    for (const lang of ['en', 'es', 'fr', 'de', 'it', 'pt', 'zh', 'ar']) {
      const d = JSON.parse(read(`i18n/${lang}.json`)).dashboard
      for (const k of keys) expect(d[k], `${lang} dashboard.${k}`).toBeTruthy()
      expect(d.firstWeekProgress, lang).toMatch(/\{done\}/)
      expect(d.firstWeekProgress, lang).toMatch(/\{total\}/)
    }
  })
})
