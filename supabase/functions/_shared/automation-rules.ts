// Rules for automation-engine (plan smooth-pondering-quill, Round B, 2026-11-30). Pure, so vitest can load it.
//
// Found 2026-11-30: the engine had never executed anything in prod. Its daily cron and the member-event
// triggers send current_setting('…service_role_key'), which is not set, so with verify_jwt the gateway
// answered 401 to every call. And the cron path never evaluated 'condition' triggers (win-back).
// Now the function runs with verify_jwt = false and checks the caller itself:
//  - 'event' calls carry body-supplied member data (event_data drives conditions), so they still need
//    the service-role key; the database triggers don't have it yet, so events stay off for now;
//  - the clock modes ('cron', 'schedule') read only database state and are bounded by each automation's
//    per-member frequency limits, so they run for any caller (like ai-health).

/** May this caller run this mode? */
export function engineCallAllowed(type: string | undefined, bearer: string | null | undefined, serviceKey: string | undefined): boolean {
  const mode = type || 'cron'
  if (mode !== 'event') return true
  return !!bearer && !!serviceKey && bearer === serviceKey
}

/** The bearer token from an Authorization header, or null. */
export function bearerOf(header: string | null | undefined): string | null {
  const m = /^Bearer\s+(.+)$/i.exec(header || '')
  const t = m ? m[1].trim() : ''
  return t && t !== 'null' && t !== 'undefined' ? t : null
}

/**
 * For a clock-driven condition ({days_since_visit: N}), the last-visit cutoff: members whose last
 * visit is at or before it qualify. Members who never visited don't (a sign-up from yesterday is
 * not a lapsed customer). Null when the condition isn't one the clock can run.
 */
export function lastVisitCutoff(condition: Record<string, unknown> | null | undefined, now: Date): string | null {
  const days = condition ? Number((condition as Record<string, unknown>).days_since_visit) : NaN
  if (!Number.isFinite(days) || days < 1) return null
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString()
}

export const MAX_OFFER_POINTS = 500

/**
 * Points a message promises and the engine must actually give (win-back "Here's 50 bonus points…",
 * birthday bonus). 0 when the message makes no offer. Capped like Royal's own guardrails.
 */
export function offerPoints(config: Record<string, unknown> | null | undefined): number {
  if (!config) return 0
  if (config.include_offer !== true && config.include_bonus !== true) return 0
  const n = Math.floor(Number(config.bonus_points))
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.min(n, MAX_OFFER_POINTS)
}

/** Has the member opted out of this channel? Same default as message-sender. */
export function channelAllowed(prefs: Record<string, boolean> | null | undefined, channel: string): boolean {
  const p = prefs || { email: true, push: true, sms: false, in_app: true }
  return !!p[channel]
}

/** Seeded templates store "\n" as two characters; emails must show line breaks, not backslashes. */
export function normalizeTemplateText(s: string | null | undefined): string | null {
  if (s == null) return s ?? null
  return s.replace(/\\n/g, '\n')
}

// ── Round D (plan create-the-plan-calm-liskov, 2026-11-30): member events and birthdays ────────────
//
// Member events reach the engine through app_events (claim_automation_events, 20261130000005), not the
// HTTP triggers: join_app writes 'member_joined', award_points writes 'tier_upgrade' {old_tier, new_tier}.

export const TIER_ORDER = ['bronze', 'silver', 'gold', 'platinum'] as const

/** bronze 0 … platinum 3; -1 for anything else. */
export function tierRank(tier: unknown): number {
  return TIER_ORDER.indexOf(String(tier ?? '').toLowerCase() as typeof TIER_ORDER[number])
}

/** An event older than this is too late to send (a welcome two days after joining reads as a bug). */
export const EVENT_MAX_AGE_HOURS = 48

export interface ClaimedEvent {
  id?: string
  app_id: string | null
  organization_id?: string | null
  member_id: string | null
  event_type: string
  event_data: Record<string, unknown> | null
  created_at?: string | null
}

export interface EngineEvent {
  event_name: string
  app_id: string
  organization_id: string | null
  member_id: string
  event_data: Record<string, unknown>
}

/**
 * The engine event for a claimed app_events row, or null to skip it.
 *  member_joined → member_joined
 *  tier_upgrade  → tier_changed {direction: 'up'}, only when the new tier ranks above the old one
 *                  (award_points writes the event on ANY change with positive points, so a member whose
 *                  tier was set above their balance would "upgrade" downwards).
 */
export function eventTrigger(row: ClaimedEvent | null | undefined, now: Date = new Date()): EngineEvent | null {
  if (!row || !row.member_id || !row.app_id) return null
  if (row.created_at) {
    const age = now.getTime() - new Date(row.created_at).getTime()
    if (Number.isFinite(age) && age > EVENT_MAX_AGE_HOURS * 3600 * 1000) return null
  }
  const data = (row.event_data && typeof row.event_data === 'object') ? row.event_data : {}
  const base = { app_id: row.app_id, organization_id: row.organization_id ?? null, member_id: row.member_id }
  if (row.event_type === 'member_joined') {
    return { ...base, event_name: 'member_joined', event_data: { ...data } }
  }
  if (row.event_type === 'tier_upgrade') {
    const oldRank = tierRank(data.old_tier)
    const newRank = tierRank(data.new_tier)
    if (newRank < 0 || newRank <= oldRank) return null
    return { ...base, event_name: 'tier_changed', event_data: { ...data, direction: 'up' } }
  }
  return null
}

/** The tier as the member sees it: the app's own name for it (tier_thresholds.gold.name), else "Gold". */
export function tierDisplayName(tier: unknown, settings: Record<string, unknown> | null | undefined): string {
  const key = String(tier ?? '').toLowerCase()
  if (!key) return 'Member'
  const thresholds = (settings?.tier_thresholds ?? null) as Record<string, unknown> | null
  const entry = thresholds && typeof thresholds === 'object' ? thresholds[key] : null
  const own = entry && typeof entry === 'object' ? String((entry as Record<string, unknown>).name ?? '').trim() : ''
  if (own) return own.slice(0, 60)
  return key.charAt(0).toUpperCase() + key.slice(1)
}

export const TIER_BENEFITS_FALLBACK = 'Every visit keeps counting toward your next reward.'

/**
 * What the new tier really unlocks. In order: the owner's own words (settings.tier_benefits[tier], a
 * string or a list), else the app's rewards kept for this tier or below (above bronze), else a line
 * that is true for every program. (Tiers pay no multiplier in check_in, so "bigger rewards every
 * visit" would be a promise nothing keeps.)
 */
export function tierBenefitsText(
  tier: unknown,
  settings: Record<string, unknown> | null | undefined,
  rewards: Array<{ name?: string | null; tier_required?: string | null }> | null | undefined
): string {
  const key = String(tier ?? '').toLowerCase()
  const own = (settings?.tier_benefits as Record<string, unknown> | undefined)?.[key]
  if (typeof own === 'string' && own.trim()) return own.trim().slice(0, 500)
  if (Array.isArray(own)) {
    const lines = own.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 5)
    if (lines.length) return lines.map((l) => `- ${l.slice(0, 120)}`).join('\n')
  }
  const rank = tierRank(key)
  const unlocked = (rewards || []).filter((r) => {
    const need = tierRank(r?.tier_required)
    return need > 0 && need <= rank && String(r?.name ?? '').trim()
  }).slice(0, 5)
  if (unlocked.length) {
    return unlocked.map((r) => `- ${String(r.name).trim().slice(0, 120)} (${tierDisplayName(r.tier_required, settings)})`).join('\n')
  }
  return TIER_BENEFITS_FALLBACK
}

const isLeapYear = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0

/**
 * Whose birthday is today (UTC): {month, days}. Feb 29 birthdays are celebrated on Feb 28 in other years.
 */
export function birthdayToday(now: Date = new Date()): { month: number; days: number[] } {
  const month = now.getUTCMonth() + 1
  const day = now.getUTCDate()
  if (month === 2 && day === 28 && !isLeapYear(now.getUTCFullYear())) return { month, days: [28, 29] }
  return { month, days: [day] }
}

/** A month/day a member may save (Feb 29 allowed). Both null = no birthday. */
export function validBirthday(month: unknown, day: unknown): boolean {
  if (month == null && day == null) return true
  const m = Number(month), d = Number(day)
  if (!Number.isInteger(m) || !Number.isInteger(d) || m < 1 || m > 12 || d < 1) return false
  const max = m === 2 ? 29 : [4, 6, 9, 11].includes(m) ? 30 : 31
  return d <= max
}
