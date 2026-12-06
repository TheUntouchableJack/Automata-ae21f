/**
 * Sign-up conversion round (plan new-sign-up-how-nested-harp, 2026-12-06).
 *
 * What PostHog showed on 2026-12-06: a visitor pressed Build My App with too little text, got only a
 * shake, and took four minutes to try again; later left sign-up after 1.7 s, which the page view alone
 * can't tell apart from someone who started the form. A direct sign-up (Janice) said nothing about her
 * business, so neither the alert nor get-started knew what she wanted to build.
 *
 * Runs the real snippets in jsdom against the real markup: the "add a few more words" hint (home page
 * and get-started), the optional business field (direct sign-ups only), signup_form_started, the
 * get-started pre-fill, and Super Admin's ?org= link from the sign-up alert.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const SIGNUP = read('app/signup.html')
const GET_STARTED = read('app/get-started.html')
const INDEX = read('index.html')
const SCRIPT = read('script.js')
const ADMIN = read('app/admin.js')
const EN = JSON.parse(read('i18n/en.json'))

// The text between two markers of a source file (both included / start included).
const between = (src, start, end) => {
  const s = src.indexOf(start)
  if (s < 0) throw new Error('marker not found: ' + start)
  const e = src.indexOf(end, s + start.length)
  if (e < 0) throw new Error('end marker not found: ' + end)
  return src.slice(s, e + end.length)
}

describe('home page: Build My App with too little text says why', () => {
  const handler = () => between(SCRIPT, 'async function handleAnalyzeBusiness() {', "    showPromptHint(false);")
  const hintFn = between(SCRIPT, 'function showPromptHint(show) {', '\n}')

  beforeEach(() => {
    const state = INDEX.match(/<div id="hero-prompt-state">[\s\S]*?<button id="analyze-business-btn"/)[0]
    document.body.innerHTML = state + '</button></div>'
  })

  it('the hint is in the markup, hidden, with its i18n key in en.json', () => {
    const hint = document.getElementById('hero-prompt-hint')
    expect(hint).not.toBeNull()
    expect(hint.hidden).toBe(true)
    expect(hint.getAttribute('data-i18n')).toBe('hero.promptTooShort')
    expect(EN.hero.promptTooShort).toBe(hint.textContent)
  })

  it('too short: hint shown, rejection tracked; typing hides it', async () => {
    const track = vi.fn()
    window.Analytics = { track }
    // eslint-disable-next-line no-new-func
    const run = new Function(`${hintFn}\n${handler()}\n}\nreturn { handleAnalyzeBusiness, showPromptHint };`)()
    document.getElementById('hero-business-prompt').value = 'coffee'
    await run.handleAnalyzeBusiness()
    expect(document.getElementById('hero-prompt-hint').hidden).toBe(false)
    expect(track).toHaveBeenCalledWith('hero_analyze_rejected', { reason: 'too_short', length: 6 })
    run.showPromptHint(false)
    expect(document.getElementById('hero-prompt-hint').hidden).toBe(true)
    delete window.Analytics
  })

  it('typing hides it (listener wired at load), and the page loads the new script and stylesheet', () => {
    expect(SCRIPT).toMatch(/document\.getElementById\('hero-business-prompt'\)\?\.addEventListener\('input', \(\) => showPromptHint\(false\)\);/)
    expect(INDEX).toContain('script.js?v=28')
    expect(INDEX).toContain('styles.css?v=23')
    expect(read('styles.css')).toMatch(/\.discovery-hint\[hidden\] \{ display: none; \}/)
  })
})

describe('get-started: the hint, and the business typed at sign-up as a start', () => {
  const gate = () => between(GET_STARTED, '(async function gate() {', '})();')

  beforeEach(() => {
    const state = GET_STARTED.match(/<div id="hero-prompt-state">[\s\S]*?<button id="analyze-business-btn"/)[0]
    document.body.innerHTML = state + '</button></div>'
  })

  const runGate = async (user) => {
    // eslint-disable-next-line no-new-func
    await new Function('requireAuth', 'coldTrack', `let currentUser; return ${gate().replace(/\}\)\(\);$/, '})()')};`)(
      async () => user, () => {})
  }

  it('pre-fills the box from user_metadata.business_type', async () => {
    await runGate({ id: 'u', user_metadata: { business_type: '  Nail salon  ' } })
    expect(document.getElementById('hero-business-prompt').value).toBe('Nail salon')
  })

  it('never overwrites what is already there, and does nothing without an answer', async () => {
    document.getElementById('hero-business-prompt').value = 'Ramen shop in Brooklyn'
    await runGate({ id: 'u', user_metadata: { business_type: 'Nail salon' } })
    expect(document.getElementById('hero-business-prompt').value).toBe('Ramen shop in Brooklyn')
    document.getElementById('hero-business-prompt').value = ''
    await runGate({ id: 'u', user_metadata: {} })
    expect(document.getElementById('hero-business-prompt').value).toBe('')
  })

  it('the too-short branch shows the hint; the page loads the new stylesheet', () => {
    const branch = between(GET_STARTED, 'async function handleAnalyze() {', 'if (hint) hint.hidden = true;')
    expect(branch).toMatch(/if \(prompt\.length < 10\) \{[\s\S]*?if \(hint\) hint\.hidden = false;\s*return;/)
    expect(document.getElementById('hero-prompt-hint').hidden).toBe(true)
    expect(GET_STARTED).toContain('href="../styles.css?v=23"')
  })
})

describe('sign-up: optional business field (direct sign-ups only) and signup_form_started', () => {
  const formMarkup = () => SIGNUP.match(/<form class="auth-form" id="signup-form">[\s\S]*?<\/form>/)[0]
  const snippet = () => between(SIGNUP, '// The homepage path already described the business', '}, { once: true });')

  const mount = (search) => {
    document.body.innerHTML = formMarkup()
    window.location.search = search
    const tracked = []
    // eslint-disable-next-line no-new-func
    new Function('royaltyWhenAnalytics', snippet())((fn) => fn({ track: (e, p) => tracked.push([e, p]) }))
    return tracked
  }

  it('the field is optional, in the form, with i18n keys in every language file', () => {
    mount('')
    const input = document.getElementById('business-type')
    expect(input).not.toBeNull()
    expect(input.required).toBe(false)
    expect(input.maxLength).toBe(80)
    for (const lang of ['en', 'es', 'fr', 'de', 'it', 'pt', 'zh', 'ar']) {
      const d = JSON.parse(read(`i18n/${lang}.json`))
      for (const k of ['businessType', 'optional', 'businessTypePlaceholder']) expect(d.auth[k], `${lang} auth.${k}`).toBeTruthy()
      expect(d.hero.promptTooShort, `${lang} hero.promptTooShort`).toBeTruthy()
    }
  })

  it('the homepage path (?onboarding=true) never asks it again', () => {
    mount('?onboarding=true')
    expect(document.getElementById('business-type')).toBeNull()
    expect(document.getElementById('email')).not.toBeNull()
  })

  it('signup_form_started fires once, on the first field touched', () => {
    const tracked = mount('?plan=growth')
    document.getElementById('email').dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    document.getElementById('password').dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    expect(tracked).toEqual([['signup_form_started', { field: 'email', from_onboarding: false }]])
  })

  it('the answer goes on the account as business_type, cleaned and capped, before signUp', () => {
    const submit = SIGNUP.slice(SIGNUP.indexOf("signupForm.addEventListener('submit'"))
    const line = submit.match(/const businessType = [^\n]+\n[^\n]+metadata\.business_type = businessType;/)
    expect(line).not.toBeNull()
    expect(submit.indexOf('metadata.business_type')).toBeLessThan(submit.indexOf('db.auth.signUp('))
    // the expression itself
    document.body.innerHTML = '<input id="business-type">'
    document.getElementById('business-type').value = '  coffee\n  shop ' + 'x'.repeat(100)
    // eslint-disable-next-line no-new-func
    const out = new Function(`const metadata = {}; ${line[0]} return metadata;`)()
    expect(out.business_type.startsWith('coffee shop x')).toBe(true)
    expect(out.business_type.length).toBe(80)
    document.getElementById('business-type').value = '   '
    // eslint-disable-next-line no-new-func
    expect(new Function(`const metadata = {}; ${line[0]} return metadata;`)()).toEqual({})
  })
})

describe("Super Admin: the sign-up alert's ?org= link", () => {
  const init = () => between(ADMIN, 'async function initAdmin() {', '\n}\n')
  const ORG = '720cb14b-6447-4573-96ac-19c454b70b71'

  const run = async (search, orgs = [{ id: ORG }]) => {
    window.location.search = search
    const calls = []
    // eslint-disable-next-line no-new-func
    const initAdmin = new Function('requireAuth', 'AppUtils', 'setupEventListeners', 'loadOrganizations', 'switchTab', 'openOrgDetail', 'allOrganizations',
      `let currentUser; const AppSidebar = undefined, AdminGrowth = undefined; ${init()} return initAdmin;`)(
      async () => ({ id: 'jay', email: 'j@x' }),
      { loadUserInfo: async () => ({ profile: { is_admin: true }, fullName: 'Jay' }) },
      () => {}, async () => {},
      async (t) => calls.push(['tab', t]), (id) => calls.push(['detail', id]), orgs)
    await initAdmin()
    return calls
  }

  it('opens that org on the Orgs tab', async () => {
    expect(await run(`?org=${ORG}`)).toEqual([['tab', 'orgs'], ['detail', ORG]])
  })
  it('ignores an unknown org, a malformed id, or no parameter', async () => {
    expect(await run('?org=4e5e3053-b1ee-4292-81fe-54c12ea5b7c9')).toEqual([])
    expect(await run("?org=x'); alert(1); //")).toEqual([])
    expect(await run('')).toEqual([])
  })
  it('admin.html loads the new admin.js', () => {
    expect(read('app/admin.html')).toContain('admin.js?v=5')
  })
})
