/**
 * Plan smooth-pondering-quill, Round A (2026-11-30): stop breaking promises.
 *
 * Before:
 *  - The weekly owner digest was queued as a member batch (segment 'custom', member_ids []), and
 *    message-sender read an unknown segment as "every member": the owner's report would have gone
 *    to every customer.
 *  - Three sets of limits: royal-ai-prompt allowed Free 0 / Starter 30 / Growth 100 / Scale ∞ Royal
 *    questions, the browser and the pages said 20 / 100 / 500 / 2,000, and the email/SMS quota
 *    functions counted 2,000 / 10,000 / 50,000 emails against a page that sells 1,000 / 5,000 / 15,000.
 *    The quota refused the LAST message of every allowance.
 *  - Free's first Royal message hit an alert() ("monthly prompt limit"): the browser read the limit
 *    from max_automations (0 on Free).
 *  - The welcome card promised "4 automations drafted" that didn't exist; Pro ($299, hidden) was
 *    named in upsells; the trial footnote showed to orgs that already used their trial; the
 *    dashboard's upgrade modal checked a limit ('projects') no plan has.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  planLimits, orgLimits, royalQuestionAllowed, FREE, SUBSCRIPTION, APPSUMO, ROYALTY_PRO, UNLIMITED,
} from '../supabase/functions/_shared/plan-limits.ts'
import { batchAudience, KNOWN_SEGMENTS } from '../supabase/functions/_shared/batch-audience.ts'
import { sendWeeklyDigest, buildOwnerDigest, digestHtml } from '../supabase/functions/_shared/owner-digest.ts'
import { sendOwnerEmail, OWNER_FROM_EMAIL } from '../supabase/functions/_shared/owner-email.ts'

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

// A slice of source between two markers that must both exist (a missing marker fails the test
// instead of slicing nothing and passing).
function slice(src, start, end) {
  const i = src.indexOf(start)
  expect(i, `start marker: ${start}`).toBeGreaterThan(-1)
  const j = src.indexOf(end, i + start.length)
  expect(j, `end marker: ${end}`).toBeGreaterThan(i)
  return src.slice(i, j)
}

// ── Fake Supabase: a chainable query that records its calls and resolves per table ─────────────
function fakeDb(handlers = {}) {
  const calls = []
  return {
    calls,
    from(table) {
      const q = { table, ops: [] }
      calls.push(q)
      const builder = new Proxy({}, {
        get(_, prop) {
          if (prop === 'then') {
            return (res, rej) => Promise.resolve(handlers[table] ? handlers[table](q) : { data: [], error: null }).then(res, rej)
          }
          return (...args) => { q.ops.push([prop, ...args]); return builder }
        },
      })
      return builder
    },
  }
}

// ── Cell values in the pricing tables: "—" = 0, "5/mo" = 5, "2,000" = 2000, "Unlimited" = -1 ───
function cellNumber(td) {
  const t = td.textContent.trim()
  if (/unlimited/i.test(t)) return -1
  if (/^[—–-]$/.test(t) || td.querySelector('.dash-icon')) return 0
  const m = t.replace(/,/g, '').match(/(\d+)/)
  return m ? Number(m[1]) : NaN
}
function rowNumbers(html, selector) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const first = doc.querySelector(selector)
  expect(first, `row ${selector}`).toBeTruthy()
  const tr = first.closest('tr')
  return [...tr.querySelectorAll('td')].slice(1).map(cellNumber)
}

// ── The newest migration that defines plan_messaging_limits, parsed ─────────────────────────────
function sqlLimits() {
  const dir = path.join(ROOT, 'supabase/migrations')
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
  const file = [...files].reverse().find((f) => /CREATE OR REPLACE FUNCTION public\.plan_messaging_limits/.test(fs.readFileSync(path.join(dir, f), 'utf8')))
  expect(file, 'a migration defines plan_messaging_limits').toBeTruthy()
  const sql = fs.readFileSync(path.join(dir, file), 'utf8')
  const fn = slice(sql, 'CREATE OR REPLACE FUNCTION public.plan_messaging_limits', '$$;')
  const caseOf = (col) => {
    const block = slice(fn, `${col} := CASE v_org.subscription_tier`, 'END;')
    const out = {}
    for (const m of block.matchAll(/WHEN '(\w+)' THEN (\d+)/g)) out[m[1]] = Number(m[2])
    return out
  }
  const free = slice(fn, '-- Free', 'END IF;')
  return {
    file,
    email: caseOf('email_limit'),
    sms: caseOf('sms_limit'),
    freeEmail: Number(free.match(/email_limit := (\d+)/)[1]),
    freeSms: Number(free.match(/sms_limit := (\d+)/)[1]),
    // The quota refuses only past the allowance
    increments: sql,
  }
}

let PL
beforeAll(() => {
  window.eval(read('app/plan-limits.js'))
  PL = window.PLAN_LIMITS
})

describe('A2: one set of limits, the same in every place', () => {
  it('server Royal question limits are Free 5 / Starter 100 / Growth 500 / Scale 2,000 (D1)', () => {
    expect(FREE.royal_queries_monthly).toBe(5)
    expect(SUBSCRIPTION.starter.royal_queries_monthly).toBe(100)
    expect(SUBSCRIPTION.growth.royal_queries_monthly).toBe(500)
    expect(SUBSCRIPTION.scale.royal_queries_monthly).toBe(2000)
  })

  it('the browser (app/plan-limits.js) holds the same numbers as the server', () => {
    expect(PL.free.royal_queries_monthly).toBe(FREE.royal_queries_monthly)
    expect(PL.free.emails_monthly).toBe(FREE.emails_monthly)
    expect(PL.free.sms_monthly).toBe(FREE.sms_monthly)
    for (const tier of ['starter', 'growth', 'scale', 'pro', 'max']) {
      expect(PL.subscription[tier].royal_queries_monthly, tier).toBe(SUBSCRIPTION[tier].royal_queries_monthly)
      expect(PL.subscription[tier].emails_monthly, tier).toBe(SUBSCRIPTION[tier].emails_monthly)
      expect(PL.subscription[tier].sms_monthly, tier).toBe(SUBSCRIPTION[tier].sms_monthly)
    }
    for (const t of [1, 2, 3]) {
      expect(PL.appsumo[t].emails_monthly, `ltd ${t}`).toBe(APPSUMO[String(t)].emails_monthly)
      expect(PL.appsumo[t].sms_monthly, `ltd ${t}`).toBe(APPSUMO[String(t)].sms_monthly)
    }
    expect(PL.royalty_pro.royal_queries_monthly).toBe(ROYALTY_PRO.royal_queries_monthly)
    expect(PL.royalty_pro.emails_monthly_bonus).toBe(ROYALTY_PRO.emails_monthly_bonus)
    expect(PL.royalty_pro.sms_monthly).toBe(ROYALTY_PRO.sms_monthly)
  })

  it('the quota SQL holds the same email and SMS numbers', () => {
    const s = sqlLimits()
    expect(s.freeEmail).toBe(FREE.emails_monthly)
    expect(s.freeSms).toBe(FREE.sms_monthly)
    for (const tier of ['starter', 'growth', 'scale', 'max']) {
      expect(s.email[tier], `email ${tier} in ${s.file}`).toBe(SUBSCRIPTION[tier].emails_monthly)
      expect(s.sms[tier], `sms ${tier} in ${s.file}`).toBe(SUBSCRIPTION[tier].sms_monthly)
    }
    // ELSE (legacy pro / unknown tier)
    const fn = slice(s.increments, 'CREATE OR REPLACE FUNCTION public.plan_messaging_limits', '$$;')
    expect(Number(slice(fn, 'email_limit := CASE v_org.subscription_tier', 'END;').match(/ELSE (\d+)/)[1])).toBe(SUBSCRIPTION.pro.emails_monthly)
    expect(Number(slice(fn, 'sms_limit := CASE v_org.subscription_tier', 'END;').match(/ELSE (\d+)/)[1])).toBe(SUBSCRIPTION.pro.sms_monthly)
  })

  it('the quota lets the last message of an allowance through (new_count > limit)', () => {
    // the newest migration that (re)defines the increment functions
    const dir = path.join(ROOT, 'supabase/migrations')
    const incFile = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().reverse()
      .find((f) => /CREATE OR REPLACE FUNCTION public\.increment_email_usage/.test(fs.readFileSync(path.join(dir, f), 'utf8')))
    expect(incFile).toBeTruthy()
    const increments = fs.readFileSync(path.join(dir, incFile), 'utf8')
    // prod's usage_tracking predates 0018 and lacked these: every quota call and bundle purchase failed
    expect(read('supabase/migrations/20261130000001_plan_limits_one_set.sql')).toMatch(/ADD COLUMN IF NOT EXISTS email_credits_purchased INTEGER NOT NULL DEFAULT 0,\s+ADD COLUMN IF NOT EXISTS sms_credits_purchased INTEGER NOT NULL DEFAULT 0;/)
    const email = slice(increments, 'CREATE OR REPLACE FUNCTION public.increment_email_usage', '$$;')
    const sms = slice(increments, 'CREATE OR REPLACE FUNCTION public.increment_sms_usage', '$$;')
    for (const fn of [email, sms]) {
      expect(fn).toMatch(/limit_reached := new_count > monthly_limit;/)
      expect(fn).not.toMatch(/new_count >= /)
      expect(fn).toMatch(/FROM plan_messaging_limits\(p_organization_id\)/)
    }
  })

  it('the pricing page and the upgrade page show the same numbers', () => {
    const order = ['free', 'starter', 'growth', 'scale']
    const want = (key) => order.map((p) => p === 'free' ? FREE[key] : SUBSCRIPTION[p][key])
    const pricing = read('pricing.html')
    expect(rowNumbers(pricing, 'td[data-i18n="pricingPage.comparison.royalChat"]')).toEqual(want('royal_queries_monthly'))
    expect(rowNumbers(pricing, 'td[data-i18n="pricingPage.comparison.emailsMonth"]')).toEqual(want('emails_monthly'))
    expect(rowNumbers(pricing, 'td[data-i18n="pricingPage.comparison.smsMonth"]')).toEqual(want('sms_monthly'))
    const upgrade = read('app/upgrade.html')
    expect(rowNumbers(upgrade, 'tr[data-limit="royal_queries_monthly"] td')).toEqual(want('royal_queries_monthly'))
    expect(rowNumbers(upgrade, 'tr[data-limit="emails_monthly"] td')).toEqual(want('emails_monthly'))
    expect(rowNumbers(upgrade, 'tr[data-limit="sms_monthly"] td')).toEqual(want('sms_monthly'))
  })

  it('every language says 5 free Royal questions, and no page still says 20', () => {
    for (const lang of ['en', 'es', 'fr', 'de', 'it', 'pt', 'zh', 'ar']) {
      const f3 = JSON.parse(read(`i18n/${lang}.json`)).pricing.free.f3
      expect(f3, lang).toMatch(/5/)
      expect(f3, lang).not.toMatch(/20/)
    }
    for (const page of ['index.html', 'pricing.html', 'app/upgrade.html']) {
      const src = read(page)
      expect(src, page).not.toMatch(/20 Royal|20 queries|<td>20\/mo<\/td>/)
    }
  })

  it('royalQuestionAllowed: Free asks 5, the 6th is refused', () => {
    const free = { plan_type: 'free' }
    expect(royalQuestionAllowed(free, 4)).toEqual({ allowed: true, limit: 5 })
    expect(royalQuestionAllowed(free, 5)).toEqual({ allowed: false, limit: 5 })
    expect(royalQuestionAllowed(null, 0).allowed).toBe(true)
  })

  it('royalQuestionAllowed reads the plan the way the browser does', () => {
    const sub = (tier) => ({ plan_type: 'subscription', subscription_tier: tier })
    expect(royalQuestionAllowed(sub('starter'), 99).allowed).toBe(true)
    expect(royalQuestionAllowed(sub('starter'), 100).allowed).toBe(false)
    expect(royalQuestionAllowed(sub('growth'), 499).allowed).toBe(true)
    expect(royalQuestionAllowed(sub('growth'), 500).allowed).toBe(false)
    expect(royalQuestionAllowed(sub('scale'), 1999).allowed).toBe(true)
    expect(royalQuestionAllowed(sub('scale'), 2000)).toEqual({ allowed: false, limit: 2000 })
    // legacy Pro and an unknown tier: unlimited, as app/plan-limits.js reads them
    expect(royalQuestionAllowed(sub('pro'), 100000)).toEqual({ allowed: true, limit: UNLIMITED })
    expect(royalQuestionAllowed(sub(null), 100000).allowed).toBe(true)
    // AppSumo: no Royal AI without the add-on, Growth-level with it
    expect(royalQuestionAllowed({ plan_type: 'appsumo_lifetime', appsumo_tier: 2 }, 0)).toEqual({ allowed: false, limit: 0 })
    expect(royalQuestionAllowed({ plan_type: 'appsumo_lifetime', appsumo_tier: 2, has_royalty_pro: true }, 499).allowed).toBe(true)
    expect(royalQuestionAllowed({ plan_type: 'appsumo_lifetime', appsumo_tier: 2, has_royalty_pro: true }, 500).allowed).toBe(false)
    // The browser gives the same answer for the same rows
    expect(window.getOrgLimits({ plan_type: 'appsumo_lifetime', appsumo_tier: 2, has_royalty_pro: true }).royal_queries_monthly).toBe(500)
  })

  it('a Super Admin override wins over the plan', () => {
    const org = { plan_type: 'free', plan_limits_override: { royal_queries_monthly: 50 } }
    expect(orgLimits(org).royal_queries_monthly).toBe(50)
    expect(royalQuestionAllowed(org, 49).allowed).toBe(true)
    expect(royalQuestionAllowed(org, 50).allowed).toBe(false)
    expect(orgLimits({ plan_type: 'free', plan_limits_override: { royal_queries_monthly: 'lots' } }).royal_queries_monthly).toBe(5)
  })

  it('LTD email limits add the Royalty Pro bonus', () => {
    expect(planLimits({ plan_type: 'appsumo_lifetime', appsumo_tier: 3, has_royalty_pro: true })).toEqual({ royal_queries_monthly: 500, emails_monthly: 15000, sms_monthly: 500 })
    expect(planLimits({ plan_type: 'appsumo_lifetime', appsumo_tier: 9 }).emails_monthly).toBe(500)
  })

  it('royal-ai-prompt enforces the shared limit and answers 429 upgrade_required', () => {
    const src = read('supabase/functions/royal-ai-prompt/index.ts')
    expect(src).toMatch(/import \{ royalQuestionAllowed \} from '\.\.\/_shared\/plan-limits\.ts'/)
    const block = slice(src, 'const quota = royalQuestionAllowed(org, monthlyUsage || 0)', '// Handle thread creation or lookup')
    expect(block).toMatch(/if \(!quota\.allowed\)/)
    expect(block).toMatch(/code: 'upgrade_required'/)
    expect(block).toMatch(/status: 429/)
    expect(src).toMatch(/\.select\('plan_type, subscription_tier, appsumo_tier, has_royalty_pro, plan_limits_override'\)/)
    // the old hardcoded table is gone
    expect(src).not.toMatch(/'starter': 30/)
    expect(src).not.toMatch(/'scale': Infinity/)
  })
})

describe('A2: the Royal chat shows the upgrade card, never an alert', () => {
  const src = read('app/crown-dashboard.js')

  it('reads the question limit from royal_queries_monthly and counts this month\'s questions', () => {
    const load = slice(src, 'async function loadPromptUsage()', 'async function countQuestionsThisMonth(')
    expect(load).toMatch(/limits\.royal_queries_monthly/)
    expect(load).toMatch(/promptState\.usage\.used = await countQuestionsThisMonth\(org\.id\)/)
    expect(load).not.toMatch(/usage\.limit = limits\.max_automations/)
  })

  it('the limit path on submit has no alert() and shows the card', () => {
    const submit = slice(src, '// Check usage limit', 'const svgIcon = sendBtn.querySelector')
    expect(submit).toMatch(/showQuestionLimit\(promptState\.usage\.limit, true\)/)
    expect(submit).not.toMatch(/alert\(/)
  })

  it('a 429 upgrade_required from the server shows the card in the chat', () => {
    const call = slice(src, "// The month's Royal questions are used up", "if (errBody && errBody.code === 'ai_busy')")
    expect(call).toMatch(/errBody\.code === 'upgrade_required'/)
    expect(call).toMatch(/limitErr\.upgradeRequired = true/)
    const catchBlock = slice(src, '} else if (e && e.upgradeRequired) {', '} else {')
    expect(catchBlock).toMatch(/showQuestionLimit\(e\.limit, true\)/)
  })

  it('showQuestionLimit runs: overlay text names the limit and the chat gets the same line', () => {
    const fn = slice(src, '    function showQuestionLimit(limit, inChat) {', '    function updatePromptUI() {')
    document.body.innerHTML = '<div id="prompt-upgrade-overlay" style="display:none"><div><p>Upgrade to ask Royal AI questions</p></div></div>'
    const appended = []
    const run = new Function('promptState', 'ChatThread', '_suggestText', `${fn}; return showQuestionLimit;`)
    const show = run({ usage: { used: 2, limit: 5 } }, { appendMessage: (r, t) => appended.push([r, t]), scrollToBottom: () => {} }, () => '')
    show(5, true)
    const overlay = document.getElementById('prompt-upgrade-overlay')
    expect(overlay.style.display).toBe('flex')
    expect(overlay.querySelector('p').textContent).toBe("You've used your 5 Royal questions this month. Upgrade to keep asking.")
    expect(appended).toEqual([['assistant', "You've used your 5 Royal questions this month. Upgrade to keep asking."]])
  })

  it('the translated line fills in the limit', () => {
    for (const lang of ['en', 'es', 'fr', 'de', 'it', 'pt', 'zh', 'ar']) {
      expect(JSON.parse(read(`i18n/${lang}.json`)).intelligence.questionLimitReached, lang).toMatch(/\{limit\}/)
    }
  })
})

describe('A1: message batches reach only who they name', () => {
  it('an explicit member list wins', () => {
    expect(batchAudience({ member_ids: ['m1'], segment: 'custom' })).toEqual({ kind: 'members', ids: ['m1'] })
  })
  it('a known segment selects its members', () => {
    for (const s of KNOWN_SEGMENTS) expect(batchAudience({ member_ids: [], segment: s })).toEqual({ kind: 'segment', segment: s })
  })
  it("the digest's old shape (segment 'custom', no members) selects nobody", () => {
    expect(batchAudience({ member_ids: [], segment: 'custom' }).kind).toBe('none')
    expect(batchAudience({ member_ids: null, segment: 'churned' }).kind).toBe('none')
    expect(batchAudience({ member_ids: [], segment: 'everyone' }).kind).toBe('none')
    expect(batchAudience({ member_ids: [], segment: null }).kind).toBe('none')
    expect(batchAudience({}).kind).toBe('none')
  })
  it('message-sender send_single answers 403 unless the caller holds the service-role key', () => {
    const src = read('supabase/functions/message-sender/index.ts')
    const single = slice(src, "if (mode === 'send_single') {", "const { member_id, channel, subject, body: messageBody } = body")
    expect(single).toMatch(/if \(!bearer \|\| bearer !== supabaseServiceKey\) \{/)
    expect(single).toMatch(/status: 403/)
  })
  it('message-sender fails such a batch before it queries members', () => {
    const src = read('supabase/functions/message-sender/index.ts')
    const proc = slice(src, 'async function processBatch(', '// Get member details')
    const guard = slice(proc, 'const audience = batchAudience(batch)', 'let memberIds')
    expect(guard).toMatch(/if \(audience\.kind === 'none'\)/)
    expect(guard).toMatch(/status: 'failed'/)
    expect(guard).toMatch(/return stats/)
    expect(proc.indexOf("const audience = batchAudience(batch)")).toBeLessThan(proc.indexOf(".from('app_members')"))
    expect(proc).toMatch(/if \(audience\.kind === 'segment'\)/)
    expect(proc).toMatch(/switch \(audience\.segment\)/)
  })
})

describe('A1: the weekly digest goes to the owner only', () => {
  const OWNER = { profiles: { id: 'u1', email: 'owner@example.com', first_name: 'Ana' } }
  const PAYLOAD = { week_start: '2026-11-23', week_end: '2026-11-29', digest_data: { week_start: '2026-11-23', week_end: '2026-11-29', total_automations: 5, active_automations: 5, paused_automations: 0, total_messages_sent: 12, avg_open_rate: 41.5 } }

  function db() {
    return fakeDb({
      organization_members: () => ({ data: OWNER, error: null }),
      business_knowledge: () => ({ data: [{ fact: 'Tuesdays are slow <b>', source_type: 'conversation' }], error: null }),
      weekly_digest_snapshots: () => ({ data: null, error: null }),
    })
  }

  it('dry run: one email, to the owner, and no message batch', async () => {
    const d = db()
    const send = vi.fn(async () => ({ success: true, messageId: 're_1' }))
    const r = await sendWeeklyDigest(d, PAYLOAD, 'org-1', { send })
    expect(r.success).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    const email = send.mock.calls[0][0]
    expect(email.to).toBe('owner@example.com')
    expect(email.subject).toBe('Weekly Automation Report: 2026-11-23 - 2026-11-29')
    expect(email.html).toContain('Hi Ana,')
    expect(email.html).toContain('Messages Sent: 12')
    expect(d.calls.map((c) => c.table)).not.toContain('app_message_batches')
    expect(d.calls.map((c) => c.table)).not.toContain('app_members')
    // the owner, of THIS org
    const owners = d.calls.find((c) => c.table === 'organization_members')
    expect(owners.ops).toContainEqual(['eq', 'organization_id', 'org-1'])
    expect(owners.ops).toContainEqual(['eq', 'role', 'owner'])
    // the snapshot is marked sent after the email
    const snap = d.calls.find((c) => c.table === 'weekly_digest_snapshots')
    expect(snap.ops[0][0]).toBe('update')
  })

  it('a failed email is a failed action, and the week is not marked sent', async () => {
    const d = db()
    const r = await sendWeeklyDigest(d, PAYLOAD, 'org-1', { send: async () => ({ success: false, error: 'Resend 500' }) })
    expect(r).toEqual({ success: false, error: 'Resend 500' })
    expect(d.calls.map((c) => c.table)).not.toContain('weekly_digest_snapshots')
  })

  it('no owner: nothing is sent', async () => {
    const d = fakeDb({ organization_members: () => ({ data: null, error: null }) })
    const send = vi.fn()
    const r = await sendWeeklyDigest(d, PAYLOAD, 'org-1', { send })
    expect(r.success).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('learned facts are escaped in the email', () => {
    const e = buildOwnerDigest({ ownerEmail: 'o@x.com', ownerName: 'Ana', digestData: PAYLOAD.digest_data, learnings: ['<script>x</script>'], weekStart: 'a', weekEnd: 'b' })
    expect(e.html).toContain('&lt;script&gt;x&lt;/script&gt;')
    expect(e.html).not.toContain('<script>x</script>')
    expect(digestHtml('a\nb\n\nc')).toContain('a<br>b')
  })

  it('royal-ai-autonomous sends the digest through sendWeeklyDigest, never a batch', () => {
    const src = read('supabase/functions/royal-ai-autonomous/index.ts')
    expect(src).not.toMatch(/executeSendWeeklyDigest/)
    expect(src).not.toMatch(/segment: 'custom'/)
    const kase = slice(src, "case 'send_weekly_digest':", 'break')
    expect(kase).toMatch(/sendWeeklyDigest\(supabase, payload, orgId, \{/)
    expect(kase).toMatch(/sendOwnerEmail\(Deno\.env\.get\('RESEND_API_KEY'\), email\)/)
  })
})

describe('sendOwnerEmail', () => {
  it('without a key it reports failure, never a fake success', async () => {
    const f = vi.fn()
    expect(await sendOwnerEmail(undefined, { to: 'o@x.com', subject: 's', html: 'h' }, f)).toEqual({ success: false, error: 'RESEND_API_KEY not set' })
    expect(f).not.toHaveBeenCalled()
  })
  it('posts one email to Resend, to the owner', async () => {
    const f = vi.fn(async () => ({ ok: true, json: async () => ({ id: 're_9' }) }))
    const r = await sendOwnerEmail('k', { to: 'o@x.com', subject: 's', html: 'h' }, f)
    expect(r).toEqual({ success: true, messageId: 're_9' })
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('https://api.resend.com/emails')
    expect(JSON.parse(init.body)).toEqual({ from: OWNER_FROM_EMAIL, to: 'o@x.com', subject: 's', html: 'h' })
  })
  it('a Resend error is a failure', async () => {
    const f = async () => ({ ok: false, status: 422, json: async () => ({ message: 'bad to' }) })
    expect(await sendOwnerEmail('k', { to: 'o@x.com', subject: 's', html: 'h' }, f)).toEqual({ success: false, error: 'Resend 422: bad to' })
  })
})

describe('A3: copy that matches the product', () => {
  it('the welcome card no longer promises 4 drafted automations, in any language', () => {
    expect(read('app/welcome-banner.js')).not.toMatch(/drafted 4 automations/)
    for (const lang of ['en', 'es', 'fr', 'de', 'it', 'pt', 'zh', 'ar']) {
      const w = JSON.parse(read(`i18n/${lang}.json`)).welcome
      expect(w.automationsDesc, lang).not.toMatch(/drafted|\b4 /)
      expect(w.automationsOnDesc, lang).toMatch(/\{count\}/)
      expect(w.automationsReadyDesc, lang).toBeTruthy()
    }
  })

  it('the welcome card says how many automations are on, from the org\'s own app rows', async () => {
    const calls = []
    const db = fakeDb({
      automation_definitions: (q) => { calls.push(q); return { data: [{ id: 'a', is_enabled: true }, { id: 'b', is_enabled: true }, { id: 'c', is_enabled: false }], error: null } },
      customer_apps: () => ({ data: [], error: null }),
    })
    document.body.innerHTML = '<div id="welcome-banner-container"></div><div id="crown-dashboard"></div>'
    window.eval(read('app/welcome-banner.js') + '\nwindow.__WB = WelcomeBanner;')
    await window.__WB.show(db, { welcome_progress: null }, 'Cafe', 'org-1')
    await new Promise((r) => setTimeout(r, 0))
    const card = document.querySelector('.welcome-card[data-card="automations"]')
    expect(card.querySelector('p').textContent).toMatch(/^2 automations are on[.:]/)
    expect(card.querySelector('.welcome-cta').textContent).toMatch(/See what's on/)
    expect(card.querySelector('.welcome-cta').getAttribute('href')).toBe('/app/automations.html?view=lifecycle')
    expect(calls[0].ops).toContainEqual(['eq', 'organization_id', 'org-1'])
    expect(calls[0].ops).toContainEqual(['not', 'app_id', 'is', null])
  })

  it('all off: the card says they are ready and off', async () => {
    const db = fakeDb({
      automation_definitions: () => ({ data: [{ id: 'a', is_enabled: false }], error: null }),
      customer_apps: () => ({ data: [], error: null }),
    })
    document.body.innerHTML = '<div id="welcome-banner-container"></div><div id="crown-dashboard"></div>'
    await window.__WB.show(db, { welcome_progress: null }, 'Cafe', 'org-1')
    await new Promise((r) => setTimeout(r, 0))
    const card = document.querySelector('.welcome-card[data-card="automations"]')
    expect(card.querySelector('p').textContent).toMatch(/off until you switch (them|it) on/)
    expect(card.querySelector('.welcome-cta').textContent).toMatch(/Turn them on/)
  })

  it('no stale "Pro" upsell: Settings names Growth, Intelligence names paid plans', () => {
    const settings = read('app/settings.html')
    expect(settings).not.toMatch(/Upgrade to Pro|a Pro Feature/)
    expect(settings).toMatch(/Upgrade to Growth to let Royal take actions on its own/)
    for (const lang of ['en', 'es', 'fr', 'de', 'it', 'pt', 'zh', 'ar']) {
      expect(JSON.parse(read(`i18n/${lang}.json`)).intelligence.seeProLink, lang).not.toMatch(/\bPro\b/)
    }
  })

  it('Royalty Pro is $79 everywhere in plan-limits.js', () => {
    const src = read('app/plan-limits.js')
    expect(src).not.toMatch(/\$49/)
    expect(src.match(/Royalty Pro \(\$79\/mo\)/g)).toHaveLength(2)
    expect(src).toMatch(/'\$79\/month - Royal AI/)
  })

  it('the dashboard has no upgrade modal for a limit no plan has', () => {
    const src = read('app/dashboard.js')
    expect(src).not.toMatch(/checkLimit\([\s\S]{0,160}'projects'/)
    expect(src).not.toMatch(/createUpgradeModal|closeUpgradeModal/)
    expect(src).not.toMatch(/showUpgradeModal/)
  })

  it('the Automations empty state offers a real next step', () => {
    const html = read('app/automations.html')
    expect(html).toMatch(/id="empty-action"/)
    const src = read('app/automations.js')
    const fn = slice(src, 'function updateEmptyState() {', "if (currentView === 'lifecycle') {")
    expect(fn).toMatch(/action\.onclick = offer \? showLifecycleView : null/)
    expect(src).not.toMatch(/'Create your first automation from a project\.'/)
  })
})
