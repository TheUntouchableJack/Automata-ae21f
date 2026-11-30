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
