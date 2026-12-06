/**
 * Confirm-email reminders (confirm-reminder, 20261206000001, plan new-sign-up-how-nested-harp).
 * Imports the REAL rules: at most two reminders (1 h and 24 h after sign-up), none after 3 days,
 * none to app members, staff or a confirmed address, none twice; and the email's escaping.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  dueReminderStage, reminderEmail, reminderName, REMINDER_WINDOW_MS, CONFIRM_REMINDER_KEY,
} from '../../supabase/functions/_shared/confirm-reminder-rules.ts'

const ROOT = path.resolve(__dirname, '../..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

const NOW = Date.parse('2026-12-06T13:00:00Z')
const M = 60_000, H = 60 * M
const who = (ageMs, over = {}) => ({
  user_id: '3d1d0069-52f4-4b25-8143-59fbca0a5838', email: 'owner@example.com',
  created_at: new Date(NOW - ageMs).toISOString(), email_confirmed_at: null, user_type: null, ...over,
})

describe('dueReminderStage', () => {
  it('nothing in the first hour', () => {
    expect(dueReminderStage(who(59 * M), [], NOW)).toBeNull()
  })
  it('stage 1 after an hour, once', () => {
    expect(dueReminderStage(who(61 * M), [], NOW)).toBe(1)
    expect(dueReminderStage(who(6 * H), [1], NOW)).toBeNull()
  })
  it('stage 2 after a day', () => {
    expect(dueReminderStage(who(25 * H), [1], NOW)).toBe(2)
    expect(dueReminderStage(who(30 * H), [1, 2], NOW)).toBeNull()
  })
  it('a missed hourly run sends only the later one, and never stage 1 after stage 2', () => {
    expect(dueReminderStage(who(26 * H), [], NOW)).toBe(2)
    expect(dueReminderStage(who(26 * H), [2], NOW)).toBeNull()
  })
  it('nothing after three days', () => {
    expect(dueReminderStage(who(REMINDER_WINDOW_MS + M), [], NOW)).toBeNull()
  })
  it('nothing to a confirmed address, an app member, staff, or no address', () => {
    expect(dueReminderStage(who(2 * H, { email_confirmed_at: new Date(NOW - H).toISOString() }), [], NOW)).toBeNull()
    expect(dueReminderStage(who(2 * H, { user_type: 'app_member' }), [], NOW)).toBeNull()
    expect(dueReminderStage(who(2 * H, { user_type: 'staff' }), [], NOW)).toBeNull()
    expect(dueReminderStage(who(2 * H, { email: null }), [], NOW)).toBeNull()
  })
  it('nothing for a created_at in the future or unreadable', () => {
    expect(dueReminderStage(who(-H), [], NOW)).toBeNull()
    expect(dueReminderStage(who(2 * H, { created_at: 'nope' }), [], NOW)).toBeNull()
  })
})

describe('reminderEmail', () => {
  it('names no markup and keeps the link inside its attribute', () => {
    const e = reminderEmail(1, '<b>Jan"ice</b>', 'https://x.supabase.co/auth/v1/verify?token=a"b&type=magiclink')
    expect(e.html).toContain('Hi bJanice/b,')
    expect(e.html).not.toContain('<b>')
    expect(e.html).toContain('href="https://x.supabase.co/auth/v1/verify?token=a%22b&type=magiclink"')
  })
  it('two different subjects; a missing name reads "there"', () => {
    expect(reminderEmail(1, 'Janice', 'https://l').subject).toBe('One click to finish setting up Royalty')
    expect(reminderEmail(2, 'Janice', 'https://l').subject).toBe('Janice, your Royalty account is waiting')
    expect(reminderEmail(2, '', 'https://l').subject).toBe('there, your Royalty account is waiting')
    expect(reminderName(' a\nb ')).toBe('a b')
  })
})

describe('the function and the migration agree', () => {
  const FN = read('supabase/functions/confirm-reminder/index.ts')
  const MIG = read('supabase/migrations/20261206000001_owner_drip_fix_confirm_reminder.sql')
  const CONFIG = read('supabase/config.toml')

  it('the switch row exists, starts held, and the function reads it', () => {
    expect(CONFIRM_REMINDER_KEY).toBe('confirm_reminder')
    expect(MIG).toMatch(/'confirm_reminder',[\s\S]*?true,\s*true,/)
    expect(FN).toMatch(/\.eq\('sequence_key', CONFIRM_REMINDER_KEY\)/)
    expect(FN).toMatch(/if \(!seq\?\.is_active\) return/)
    expect(FN).toMatch(/const held = seq\.hold_sends !== false/)
  })
  it('a held run claims as held and generates no link', () => {
    const heldBranch = FN.slice(FN.indexOf('if (held) {'), FN.indexOf('generateLink'))
    expect(heldBranch).toMatch(/lifecycle_email_held/)
    expect(heldBranch).toMatch(/continue/)
    expect(FN.indexOf("p_held: held")).toBeLessThan(FN.indexOf('if (held) {'))
  })
  it('the lookups are service role only; the hourly job calls the function with no key', () => {
    for (const fn of ['confirm_reminder_candidates()', 'claim_confirm_reminder(UUID, SMALLINT, BOOLEAN)']) {
      expect(MIG).toContain(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated;`)
      expect(MIG).toContain(`GRANT EXECUTE ON FUNCTION public.${fn} TO service_role;`)
    }
    expect(MIG).toMatch(/cron\.schedule\(\s*'confirm-reminder-hourly'/)
    expect(MIG).toContain("url := 'https://vhpmmfhfwnpmavytoomd.supabase.co/functions/v1/confirm-reminder'")
    expect(MIG).not.toMatch(/current_setting\('supabase\./)
    expect(CONFIG).toMatch(/\[functions\.confirm-reminder\]\nverify_jwt = false/)
  })
})
