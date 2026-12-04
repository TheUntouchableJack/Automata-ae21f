/**
 * The owner welcome asked for without a key (20261204000001, plan lexical-churning-cat).
 *
 * The database holds no service-role key, so the auth.users triggers call smb-lifecycle-email with
 * only { type: 'welcome', user_id }. These tests import the REAL checkKeylessWelcome and pin that
 * such a call sends a welcome only to an owner confirmed in the last 10 minutes who never got one,
 * with the address and name read from Auth, never from the request.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  checkKeylessWelcome, plainName, KEYLESS_WELCOME_MAX_AGE_MS,
} from '../../supabase/functions/_shared/keyless-welcome.ts'

const root = path.resolve(__dirname, '../..')
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8')

const NOW = Date.parse('2026-12-04T12:00:00Z')
const UID = '66c0d508-5764-43ce-8ec8-f75e1439e92e'
const ago = (ms) => new Date(NOW - ms).toISOString()

// A fake client: one auth user, and the welcome rows self_growth_log holds. Records every filter.
function fakeClient({ user = null, userError = null, sentRows = [], sentError = null } = {}) {
  const calls = { getUserById: [], filters: [], table: null }
  const chain = {
    select() { return chain },
    eq(col, val) { calls.filters.push([col, val]); return chain },
    limit() { return Promise.resolve({ data: sentError ? null : sentRows, error: sentError }) },
  }
  return {
    calls,
    auth: { admin: { getUserById: async (id) => { calls.getUserById.push(id); return { data: { user }, error: userError } } } },
    from(t) { calls.table = t; return chain },
  }
}
const owner = (over = {}) => ({
  id: UID, email: 'owner@example.com', email_confirmed_at: ago(60_000),
  user_metadata: { first_name: 'Abundance', last_name: 'O' }, ...over,
})

describe('checkKeylessWelcome', () => {
  it('sends to a fresh owner, with the address and name from Auth (not the request)', async () => {
    const c = fakeClient({ user: owner() })
    const r = await checkKeylessWelcome(c, { type: 'welcome', user_id: UID, email: 'attacker@evil.test', first_name: '<b>x</b>' }, NOW)
    expect(r).toEqual({ ok: true, type: 'welcome', email: 'owner@example.com', first_name: 'Abundance', user_id: UID })
    expect(c.calls.getUserById).toEqual([UID])
  })

  it('the name is the Auth one, made plain; a request name never fills a gap', async () => {
    const marked = fakeClient({ user: owner({ user_metadata: { first_name: '<script>x</script>Jo' } }) })
    expect((await checkKeylessWelcome(marked, { type: 'welcome', user_id: UID }, NOW)).first_name).toBe('scriptx/scriptJo')
    const nameless = fakeClient({ user: owner({ user_metadata: {} }) })
    expect((await checkKeylessWelcome(nameless, { type: 'welcome', user_id: UID, first_name: 'Injected' }, NOW)).first_name).toBe('')
  })

  it('looks for an earlier COMPLETED welcome for this user in self_growth_log', async () => {
    const c = fakeClient({ user: owner() })
    await checkKeylessWelcome(c, { type: 'welcome', user_id: UID }, NOW)
    expect(c.calls.table).toBe('self_growth_log')
    expect(c.calls.filters).toEqual(expect.arrayContaining([
      ['action_type', 'lifecycle_email_sent'], ['status', 'completed'],
      ['metadata->>type', 'welcome'], ['metadata->>user_id', UID],
    ]))
  })

  it('refuses every other email type: those stay service-role only', async () => {
    for (const type of ['winback_offer', 'onboarding_create_app', 'milestone_first_customer', undefined, 'Welcome']) {
      const c = fakeClient({ user: owner() })
      const r = await checkKeylessWelcome(c, { type, user_id: UID }, NOW)
      expect(r).toEqual({ ok: false, status: 403, error: 'Service role only' })
      expect(c.calls.getUserById).toEqual([])
    }
  })

  it('refuses a missing or malformed user id without asking Auth', async () => {
    for (const user_id of [undefined, '', 'not-a-uuid', UID + 'x', "' or 1=1 --"]) {
      const c = fakeClient({ user: owner() })
      const r = await checkKeylessWelcome(c, { type: 'welcome', user_id }, NOW)
      expect(r.ok).toBe(false)
      expect(c.calls.getUserById).toEqual([])
    }
  })

  it('refuses an unknown user, an Auth error and a user with no email', async () => {
    expect((await checkKeylessWelcome(fakeClient({ user: null }), { type: 'welcome', user_id: UID }, NOW)).status).toBe(403)
    expect((await checkKeylessWelcome(fakeClient({ user: owner(), userError: { message: 'x' } }), { type: 'welcome', user_id: UID }, NOW)).status).toBe(403)
    expect((await checkKeylessWelcome(fakeClient({ user: owner({ email: null }) }), { type: 'welcome', user_id: UID }, NOW)).status).toBe(403)
  })

  it('refuses app members and staff', async () => {
    for (const user_type of ['app_member', 'staff']) {
      const c = fakeClient({ user: owner({ user_metadata: { first_name: 'M', user_type } }) })
      expect(await checkKeylessWelcome(c, { type: 'welcome', user_id: UID }, NOW)).toEqual({ ok: false, status: 403, error: 'Not an owner' })
    }
    const asOwner = fakeClient({ user: owner({ user_metadata: { first_name: 'O', user_type: 'owner' } }) })
    expect((await checkKeylessWelcome(asOwner, { type: 'welcome', user_id: UID }, NOW)).ok).toBe(true)
  })

  it('sends only within 10 minutes of confirming (a minute of clock skew allowed)', async () => {
    const at = async (confirmed) => (await checkKeylessWelcome(fakeClient({ user: owner({ email_confirmed_at: confirmed }) }), { type: 'welcome', user_id: UID }, NOW))
    expect((await at(ago(KEYLESS_WELCOME_MAX_AGE_MS))).ok).toBe(true)
    expect(await at(ago(KEYLESS_WELCOME_MAX_AGE_MS + 1000))).toEqual({ ok: false, status: 409, error: 'Not a new confirmation' })
    expect((await at(ago(-30_000))).ok).toBe(true)
    expect((await at(ago(-120_000))).ok).toBe(false)
    expect((await at(null)).ok).toBe(false)
    expect((await at(undefined)).ok).toBe(false)
    expect((await at('garbage')).ok).toBe(false)
  })

  it('never sends a second welcome, and fails closed when it cannot check', async () => {
    expect(await checkKeylessWelcome(fakeClient({ user: owner(), sentRows: [{ id: 1 }] }), { type: 'welcome', user_id: UID }, NOW))
      .toEqual({ ok: false, status: 409, error: 'Welcome already sent' })
    expect(await checkKeylessWelcome(fakeClient({ user: owner(), sentError: { message: 'down' } }), { type: 'welcome', user_id: UID }, NOW))
      .toEqual({ ok: false, status: 500, error: 'Could not check earlier welcomes' })
  })

  it('takes a plain name: no markup, one line, 60 characters at most', () => {
    expect(plainName('<img src=x onerror=alert(1)>Jo')).toBe('img src=x onerror=alert(1)Jo')
    expect(plainName('Tom & "Jerry"')).toBe('Tom Jerry')
    expect(plainName('a\nb\r\nc')).toBe('abc')
    expect(plainName('x'.repeat(100))).toHaveLength(60)
    expect(plainName(undefined)).toBe('')
    expect(plainName(null)).toBe('')
  })
})

describe('smb-lifecycle-email wiring', () => {
  const src = read('supabase/functions/smb-lifecycle-email/index.ts')

  it('uses checkKeylessWelcome only when the caller has no service-role key', () => {
    expect(src).toContain("import { checkKeylessWelcome } from '../_shared/keyless-welcome.ts'")
    const keyBranch = src.indexOf('if (token === supabaseServiceKey) {')
    const elseBranch = src.indexOf('} else {', keyBranch)
    const check = src.indexOf('checkKeylessWelcome(supabase, body)')
    expect(keyBranch).toBeGreaterThan(0)
    expect(check).toBeGreaterThan(elseBranch)
  })

  it('a refused keyless call returns before anything is sent', () => {
    const refused = src.indexOf('if (!welcome.ok) {')
    const ret = src.indexOf('return new Response', refused)
    const send = src.indexOf('await sendEmail(')
    expect(refused).toBeGreaterThan(0)
    expect(ret).toBeGreaterThan(refused)
    expect(send).toBeGreaterThan(ret)
  })
})

describe('the triggers call these functions with a URL and no key', () => {
  const mig = read('supabase/migrations/20261204000001_signup_alert_welcome_on_confirm.sql')
  const bodyOf = (name) => {
    const i = mig.indexOf(`CREATE OR REPLACE FUNCTION public.${name}()`)
    const a = mig.indexOf('AS $$', i)
    return mig.slice(a, mig.indexOf('$$;', a + 5))
  }

  it('handle_new_user: signup-notify and the welcome by their full URLs, no current_setting', () => {
    const b = bodyOf('handle_new_user')
    expect(b).not.toContain('current_setting')
    expect(b).not.toContain('Authorization')
    expect(b).toContain("url := 'https://vhpmmfhfwnpmavytoomd.supabase.co/functions/v1/signup-notify'")
    expect(b).toContain("url := 'https://vhpmmfhfwnpmavytoomd.supabase.co/functions/v1/smb-lifecycle-email'")
    expect(b).toMatch(/IF NEW\.email_confirmed_at IS NOT NULL THEN\s+BEGIN\s+PERFORM net\.http_post\(\s+url := '[^']+smb-lifecycle-email'/)
  })

  it('send_owner_welcome_on_confirm: owners only, the welcome with just the user id', () => {
    const b = bodyOf('send_owner_welcome_on_confirm')
    expect(b).toContain("IN ('app_member', 'staff')")
    expect(b).toContain("jsonb_build_object('type', 'welcome', 'user_id', NEW.id::text)")
    expect(b).toContain('EXCEPTION WHEN OTHERS')
    expect(mig).toMatch(/AFTER UPDATE OF email_confirmed_at ON auth\.users\s+FOR EACH ROW\s+WHEN \(OLD\.email_confirmed_at IS NULL AND NEW\.email_confirmed_at IS NOT NULL\)/)
  })
})
