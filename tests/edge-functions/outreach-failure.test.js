/**
 * Outreach sends that fail stop retrying (2026-12-04).
 *
 * send-approved-outreach put every failed send back to 'draft', so a bad address was retried by the
 * 30-minute batch forever (test-signup@example.com, ~200 failures a day since 09-08). These tests import
 * the REAL ../_shared/outreach-failure.ts and pin: Resend 422 stops at once; anything else retries
 * (as 'approved') OUTREACH_MAX_ATTEMPTS times in all; an unreadable attempt count stops; and the
 * function uses it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  statusAfterFailure, recordOutreachFailure, OUTREACH_MAX_ATTEMPTS,
} from '../../supabase/functions/_shared/outreach-failure.ts'

const root = path.resolve(__dirname, '../..')
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8')
const ITEM = { id: '2fce2e3f-e875-4a69-a713-edd9876acd07', target_email: 'owner@example.com' }

// A fake client: self_growth_log holds `prior` earlier failures for the item. Records writes.
function fakeClient({ prior = 0, countError = null } = {}) {
  const calls = { countFilters: [], updates: [], inserts: [] }
  return {
    calls,
    from(table) {
      if (table === 'self_growth_log') {
        const q = {
          select(_cols, opts) { calls.countOpts = opts; return q },
          eq(col, val) { calls.countFilters.push([col, val]); return q },
          then(res, rej) { return Promise.resolve(countError ? { count: null, error: countError } : { count: prior, error: null }).then(res, rej) },
        }
        return { select: q.select, insert: async (row) => { calls.inserts.push(row); return { error: null } } }
      }
      if (table === 'outreach_queue') {
        return {
          update(row) {
            return { eq: async (col, val) => { calls.updates.push({ row, where: [col, val] }); return { error: null } } }
          },
        }
      }
      throw new Error('unexpected table ' + table)
    },
  }
}

describe('statusAfterFailure', () => {
  it('Resend 422 (an invalid address) stops at once', () => {
    expect(statusAfterFailure(422, 1)).toBe('bounced')
  })
  it(`anything else retries as approved until attempt ${OUTREACH_MAX_ATTEMPTS}, then stops`, () => {
    for (const s of [429, 500, 503, 401, 403, 400, null]) {
      for (let a = 1; a < OUTREACH_MAX_ATTEMPTS; a++) expect(statusAfterFailure(s, a)).toBe('approved')
      expect(statusAfterFailure(s, OUTREACH_MAX_ATTEMPTS)).toBe('bounced')
      expect(statusAfterFailure(s, OUTREACH_MAX_ATTEMPTS + 40)).toBe('bounced')
    }
  })
  it('is a small number: a bad item cannot fail more than a few times', () => {
    expect(OUTREACH_MAX_ATTEMPTS).toBeGreaterThanOrEqual(2)
    expect(OUTREACH_MAX_ATTEMPTS).toBeLessThanOrEqual(10)
  })
})

describe('recordOutreachFailure', () => {
  it('first transient failure: back to approved, attempt 1, logged with the item id', async () => {
    const c = fakeClient({ prior: 0 })
    const r = await recordOutreachFailure(c, ITEM, 'Resend 500: down', 500)
    expect(r).toEqual({ status: 'approved', attempt: 1 })
    expect(c.calls.countFilters).toEqual(expect.arrayContaining([['action_type', 'outreach_failed'], ['metadata->>outreach_id', ITEM.id]]))
    expect(c.calls.countOpts).toEqual({ count: 'exact', head: true })
    expect(c.calls.updates).toHaveLength(1)
    expect(c.calls.updates[0].where).toEqual(['id', ITEM.id])
    expect(c.calls.updates[0].row.status).toBe('approved')
    expect(c.calls.updates[0].row.outcome).toContain(`attempt 1 of ${OUTREACH_MAX_ATTEMPTS}`)
    expect(c.calls.inserts).toHaveLength(1)
    expect(c.calls.inserts[0]).toMatchObject({
      action_type: 'outreach_failed', status: 'failed',
      metadata: { outreach_id: ITEM.id, http_status: 500, attempt: 1, next_status: 'approved' },
    })
  })

  it(`the ${OUTREACH_MAX_ATTEMPTS}th failure stops it`, async () => {
    const c = fakeClient({ prior: OUTREACH_MAX_ATTEMPTS - 1 })
    expect(await recordOutreachFailure(c, ITEM, 'Network error: reset', null)).toEqual({ status: 'bounced', attempt: OUTREACH_MAX_ATTEMPTS })
    expect(c.calls.updates[0].row.status).toBe('bounced')
    expect(c.calls.updates[0].row.outcome).toContain(`Stopped after ${OUTREACH_MAX_ATTEMPTS} failed attempts`)
  })

  it('an item that already failed hundreds of times stops on its next failure', async () => {
    const c = fakeClient({ prior: 680 })
    expect((await recordOutreachFailure(c, ITEM, 'Resend 503', 503)).status).toBe('bounced')
  })

  it('a 422 stops on the first failure, and says the address was rejected', async () => {
    const c = fakeClient({ prior: 0 })
    expect(await recordOutreachFailure(c, ITEM, 'Resend 422: Invalid `to` field', 422)).toEqual({ status: 'bounced', attempt: 1 })
    expect(c.calls.updates[0].row.outcome).toMatch(/^Address rejected, not retried/)
  })

  it('an unreadable attempt count stops the item (never sending beats sending forever)', async () => {
    const c = fakeClient({ countError: { message: 'db down' } })
    expect((await recordOutreachFailure(c, ITEM, 'Resend 500', 500)).status).toBe('bounced')
  })
})

describe('send-approved-outreach wiring', () => {
  const src = read('supabase/functions/send-approved-outreach/index.ts')

  it('a failed send goes through recordOutreachFailure and never straight back to draft', () => {
    expect(src).toContain("import { recordOutreachFailure } from '../_shared/outreach-failure.ts'")
    expect(src).toMatch(/recordOutreachFailure\(supabase, item, error, result\.httpStatus \?\? null\)/)
    expect(src).not.toMatch(/status:\s*'draft'/)
  })

  it('sendEmail reports the HTTP status and turns a network error into a failed attempt', () => {
    expect(src).toMatch(/httpStatus: response\.status/)
    // The catch must wrap the Resend call itself: try { response = await fetch(…) } catch → a failed attempt.
    expect(src).toMatch(/try \{\s*response = await fetch\('https:\/\/api\.resend\.com\/emails', \{[\s\S]*?\n {4}\}\)\n {2}\} catch \(err\) \{\s*\/\/ A network error[^\n]*\n\s*return \{ success: false, error: `Network error:/)
  })
})

describe('the owner welcome email', () => {
  const src = read('supabase/functions/smb-lifecycle-email/index.ts')
  const welcome = src.slice(src.indexOf("case 'welcome':"), src.indexOf("case 'onboarding_create_app':"))

  it('says the app is a draft and names the first-week steps, not "describe your business"', () => {
    expect(welcome).not.toMatch(/describe your business/i)
    expect(welcome).not.toMatch(/60 seconds/)
    expect(welcome).toContain("It's a draft for now, so customers can't join it yet.")
    expect(welcome).toContain('Publish your app.')
    expect(welcome).toContain('Print your QR sign')
    expect(welcome).toContain('Join as your first customer')
    expect(welcome).toContain('"Your first week" card')
    expect(welcome).toContain('href="https://royaltyapp.ai/app/dashboard.html"')
  })

  it('the steps match the dashboard card', () => {
    const en = JSON.parse(read('i18n/en.json'))
    const d = en.dashboard
    expect(d.firstWeekTitle).toBe('Your first week')
    expect(d.firstWeekPublish).toBe('Publish your app')
    expect(d.firstWeekSign).toMatch(/^Print your QR sign/)
    expect(d.firstWeekJoin).toMatch(/^Join as your first customer/)
  })
})
