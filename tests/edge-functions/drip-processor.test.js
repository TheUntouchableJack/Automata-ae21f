/**
 * The owner email drips, run nightly by royalty-self-growth (plan new-sign-up-how-nested-harp, 2026-12-06).
 *
 * Found in prod: the processor claimed each onboarding row, left it with `continue` (not due yet, or the
 * welcome counted as "sent today") without releasing the claim, and only ever claimed unclaimed rows.
 * Every onboarding row since July sat at step 1 under a dead run's id: no onboarding email ever went.
 *
 * These tests run the REAL processDripSequences (_shared/drip-processor.ts) against an in-memory fake of
 * the supabase-js calls it makes, with the step definitions prod has after 20261206000001.
 */
import { describe, it, expect } from 'vitest'
import { processDripSequences } from '../../supabase/functions/_shared/drip-processor.ts'
import { stepsFromDefinitions, decideDripStep } from '../../supabase/functions/_shared/drip-rules.ts'

const H = 3_600_000
const SIGNUP = Date.parse('2026-12-07T10:00:00Z')
const ORG = '1fcde107-b5fa-426a-b0ce-5c3a038492d0'
const OWNER = '6d0a3c1e-0000-4000-8000-000000000001'

// prod's onboarding definitions after 20261206000001
const DEFS = [
  { sequence_key: 'onboarding', sequence_step: 2, template_key: 'onboarding_create_app', delay_minutes: 1440, target_filter: { skip_condition: 'has_customer_app' }, is_enabled: true },
  { sequence_key: 'onboarding', sequence_step: 3, template_key: 'onboarding_publish', delay_minutes: 4320, target_filter: { skip_condition: 'has_published_app' }, is_enabled: true },
  { sequence_key: 'onboarding', sequence_step: 4, template_key: 'onboarding_add_customers', delay_minutes: 10080, target_filter: { skip_condition: 'has_customers' }, is_enabled: true },
  { sequence_key: 'onboarding', sequence_step: 5, template_key: 'onboarding_checkin', delay_minutes: 20160, target_filter: { skip_condition: 'has_ten_members' }, is_enabled: true },
]

// ---- an in-memory fake of the supabase-js query builder (only what the processor uses) ----
function fakeDb(tables, { users = {} } = {}) {
  const writes = []
  const get = (row, col) => {
    if (col.includes('->>')) {
      const [c, k] = col.split('->>')
      const v = row[c]?.[k]
      return v == null ? v : String(v)
    }
    return row[col]
  }
  function from(table) {
    const rows = () => (tables[table] ||= [])
    let op = 'select', payload = null, limitN = null, single = null, head = false
    const filters = []
    const match = (row) => filters.every(([kind, col, val]) => {
      const v = get(row, col)
      if (kind === 'eq') return v != null && String(v) === String(val)
      if (kind === 'is') return val === null ? v == null : v === val
      if (kind === 'lt') return v != null && v < val
      if (kind === 'notnull') return v != null
      return true
    })
    const exec = () => {
      let hit = rows().filter(match)
      if (op === 'update') { hit.forEach((r) => Object.assign(r, payload)); writes.push({ table, op, payload, n: hit.length }); return { data: null, error: null } }
      if (op === 'insert') { rows().push({ ...payload }); writes.push({ table, op, payload }); return { data: null, error: null } }
      if (head) return { count: hit.length, data: null, error: null }
      if (limitN != null) hit = hit.slice(0, limitN)
      if (single) return { data: hit[0] ? { ...hit[0] } : null, error: null }
      return { data: hit.map((r) => ({ ...r })), error: null }
    }
    const b = {
      select(_c, o) { if (o?.head) head = true; return b },
      update(p) { op = 'update'; payload = p; return b },
      insert(p) { op = 'insert'; payload = p; return b },
      eq(c, v) { filters.push(['eq', c, v]); return b },
      is(c, v) { filters.push(['is', c, v]); return b },
      lt(c, v) { filters.push(['lt', c, v]); return b },
      not(c) { filters.push(['notnull', c]); return b },
      order() { return b },
      limit(n) { limitN = n; return b },
      maybeSingle() { single = true; return b },
      single() { single = true; return b },
      then(res, rej) { return Promise.resolve(exec()).then(res, rej) },
    }
    return b
  }
  return {
    tables, writes, from,
    rpc: async () => ({ data: null, error: { message: 'no such rpc' } }),
    auth: { admin: { getUserById: async (id) => ({ data: { user: users[id] || null }, error: null }) } },
  }
}

function world({ held = false, internal = false, confirmed = true, apps = [], state = {}, extraSeq = [] } = {}) {
  const db = fakeDb({
    automation_sequences: [
      { sequence_key: 'onboarding', is_active: true, hold_sends: held, steps: [] },
      { sequence_key: 'confirm_reminder', is_active: true, hold_sends: true, steps: [{ step: 1, template_key: 'confirm_reminder', delay_hours: 1 }] },
      ...extraSeq,
    ],
    automation_definitions: DEFS.map((d) => ({ ...d })),
    automation_sequence_state: [{
      id: 'st-1', organization_id: ORG, sequence_key: 'onboarding', current_step: 1,
      started_at: new Date(SIGNUP).toISOString(), last_sent_at: new Date(SIGNUP).toISOString(),
      completed_at: null, processing_instance: null, processing_started_at: null, ...state,
    }],
    organizations: [{ id: ORG, is_internal: internal }],
    organization_members: [{ organization_id: ORG, user_id: OWNER, role: 'owner', profiles: { email: 'owner@example.com', first_name: 'Abundance' } }],
    customer_apps: apps.map((a, i) => ({ id: 'app-' + i, organization_id: ORG, deleted_at: null, is_published: false, ...a })),
    app_members: [],
    ai_prompts: [],
    self_growth_log: [],
  }, { users: { [OWNER]: { id: OWNER, email_confirmed_at: confirmed ? new Date(SIGNUP + 60_000).toISOString() : null } } })
  return db
}

async function run(db, at, { isPaused = false, instanceId = 'run-' + at } = {}) {
  const sent = []
  const fetchStub = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return { status: 200, json: async () => ({ success: true }) } }
  const n = await processDripSequences(db, {
    isPaused, instanceId, supabaseUrl: 'https://x.supabase.co', serviceKey: 'svc', now: () => at, fetch: fetchStub,
  })
  return { n, sent }
}

const row = (db) => db.tables.automation_sequence_state[0]
const heldRows = (db) => db.tables.self_growth_log.filter((r) => r.action_type === 'lifecycle_email_held')

describe('claims are always released (the bug that held every onboarding row since July)', () => {
  it('a row that is not due yet keeps no claim after the run', async () => {
    const db = world()
    await run(db, SIGNUP + 13 * H) // 23:00 the same day: step 2 is due at 24 h
    expect(row(db).processing_instance).toBeNull()
    expect(row(db).current_step).toBe(1)
  })

  it('so the next night the same row is processed (live: day-1 email goes)', async () => {
    const db = world()
    await run(db, SIGNUP + 13 * H)
    const { n, sent } = await run(db, SIGNUP + 37 * H)
    expect(n).toBe(1)
    expect(sent.map((s) => s.body.type)).toEqual(['onboarding_create_app'])
    expect(sent[0].url).toBe('https://x.supabase.co/functions/v1/smb-lifecycle-email')
    expect(row(db).current_step).toBe(2)
    expect(row(db).processing_instance).toBeNull()
  })

  it('a claim left by a dead run months ago is taken back', async () => {
    const db = world({ state: { processing_instance: 'dead-run', processing_started_at: '2026-07-20T23:00:00Z' } })
    const { sent } = await run(db, SIGNUP + 37 * H)
    expect(sent).toHaveLength(1)
    expect(row(db).processing_instance).toBeNull()
  })

  it('a claim another run took minutes ago is left alone', async () => {
    const db = world({ state: { processing_instance: 'other-run', processing_started_at: new Date(SIGNUP + 37 * H - 5 * 60_000).toISOString() } })
    const { sent } = await run(db, SIGNUP + 37 * H)
    expect(sent).toHaveLength(0)
    expect(row(db).processing_instance).toBe('other-run')
  })
})

describe('timing', () => {
  it('reads the delays again: day 1, 3, 7, 14 from sign-up', () => {
    const steps = stepsFromDefinitions(DEFS, [])
    expect(steps.map((s) => [s.step, s.delay_hours])).toEqual([[2, 24], [3, 72], [4, 168], [5, 336]])
    // the bug: delay_minutes 0 and no delay_hours made every step due at once
    const broken = stepsFromDefinitions(DEFS.map((d) => ({ ...d, delay_minutes: 0 })), [])
    expect(broken.every((s) => s.delay_hours === 0)).toBe(true)
  })

  it('one email per night at most, 20 h apart', async () => {
    const db = world()
    await run(db, SIGNUP + 37 * H)
    const again = await run(db, SIGNUP + 38 * H)
    expect(again.sent).toHaveLength(0)
  })

  it('a disabled step is passed over', () => {
    const steps = stepsFromDefinitions(DEFS.map((d) => (d.sequence_step === 2 ? { ...d, is_enabled: false } : d)), [])
    const d = decideDripStep(steps, { current_step: 1, started_at: new Date(SIGNUP).toISOString(), last_sent_at: null }, SIGNUP + H)
    expect(d.kind).toBe('skip')
  })
})

describe('steps that do not apply', () => {
  it('a draft app at day 3: create-app is skipped, publish is the one sent', async () => {
    const db = world({ apps: [{ is_published: false }] })
    const { sent } = await run(db, SIGNUP + 85 * H)
    expect(sent.map((s) => s.body.type)).toEqual(['onboarding_publish'])
    expect(row(db).current_step).toBe(3)
  })

  it('a published app at day 3: both skipped, and the row waits for day 7 at step 3', async () => {
    const db = world({ apps: [{ is_published: true }] })
    const { sent } = await run(db, SIGNUP + 85 * H)
    expect(sent).toHaveLength(0)
    expect(row(db).current_step).toBe(3)
    expect(row(db).completed_at).toBeNull()
  })

  it('a deleted app does not count as having one', async () => {
    const db = world({ apps: [{ is_published: false, deleted_at: '2026-12-07T12:00:00Z' }] })
    const { sent } = await run(db, SIGNUP + 37 * H)
    expect(sent.map((s) => s.body.type)).toEqual(['onboarding_create_app'])
  })
})

describe('held (Jay, 2026-12-06: "hold off on emails")', () => {
  it('records who would get what, once, sends nothing and does not advance', async () => {
    const db = world({ held: true, apps: [{ is_published: false }] })
    const first = await run(db, SIGNUP + 85 * H)
    const second = await run(db, SIGNUP + 109 * H)
    expect(first.sent).toHaveLength(0)
    expect(second.sent).toHaveLength(0)
    expect(heldRows(db)).toHaveLength(1)
    expect(heldRows(db)[0]).toMatchObject({ status: 'skipped', metadata: { type: 'onboarding_publish', org_id: ORG, email: 'owner@example.com' } })
    expect(row(db).processing_instance).toBeNull()
  })

  it('switching it on sends the held email the next night', async () => {
    const db = world({ held: true, apps: [{ is_published: false }] })
    await run(db, SIGNUP + 85 * H)
    db.tables.automation_sequences[0].hold_sends = false
    const { sent } = await run(db, SIGNUP + 109 * H)
    expect(sent.map((s) => s.body.type)).toEqual(['onboarding_publish'])
  })
})

describe('who never gets it', () => {
  it('a test org: closed, nothing sent or held', async () => {
    const db = world({ internal: true })
    const { sent } = await run(db, SIGNUP + 37 * H)
    expect(sent).toHaveLength(0)
    expect(heldRows(db)).toHaveLength(0)
    expect(row(db).completed_at).not.toBeNull()
  })

  it('an owner who has not confirmed: the row waits (the confirm reminder is theirs)', async () => {
    const db = world({ confirmed: false })
    const { sent } = await run(db, SIGNUP + 37 * H)
    expect(sent).toHaveLength(0)
    expect(row(db).completed_at).toBeNull()
    expect(row(db).processing_instance).toBeNull()
  })

  it('the confirm_reminder sequence is not processed here', async () => {
    const db = world()
    await run(db, SIGNUP + 37 * H)
    const touched = db.writes.filter((w) => w.table === 'automation_sequence_state' && w.op === 'update' && w.payload.processing_instance)
    expect(touched.every((w) => w.n <= 1)).toBe(true)
  })

  it('paused mode plans the email and sends nothing', async () => {
    const db = world()
    const { sent } = await run(db, SIGNUP + 37 * H, { isPaused: true })
    expect(sent).toHaveLength(0)
    expect(db.tables.self_growth_log.map((r) => r.action_type)).toEqual(['sequence_step_planned'])
  })
})
