// One set of plan limits for the server (plan smooth-pondering-quill, Round A, 2026-11-30).
//
// These numbers must match app/plan-limits.js (the browser), the messaging quota functions in
// supabase/migrations (increment_email_usage / increment_sms_usage / get_messaging_usage) and the
// pricing + upgrade pages. tests/plan-limits-agree.test.js parses all of them and fails on any
// mismatch, so change them together.
//
// -1 means unlimited. Pure: no Deno or Supabase imports, so vitest can load it.

export const UNLIMITED = -1

export interface PlanRow {
  plan_type?: string | null
  subscription_tier?: string | null
  appsumo_tier?: number | string | null
  has_royalty_pro?: boolean | null
  plan_limits_override?: Record<string, unknown> | null
}

export interface ServerLimits {
  royal_queries_monthly: number
  emails_monthly: number
  sms_monthly: number
}

// Free sends a taste (D2): 50 emails a month, enough for its win-back; no SMS.
export const FREE: ServerLimits = { royal_queries_monthly: 5, emails_monthly: 50, sms_monthly: 0 }

// Starter / Growth / Scale are sold today; pro / max are legacy tiers for grandfathered subscribers.
export const SUBSCRIPTION: Record<string, ServerLimits> = {
  starter: { royal_queries_monthly: 100, emails_monthly: 1000, sms_monthly: 100 },
  growth: { royal_queries_monthly: 500, emails_monthly: 5000, sms_monthly: 300 },
  scale: { royal_queries_monthly: 2000, emails_monthly: 15000, sms_monthly: 750 },
  pro: { royal_queries_monthly: UNLIMITED, emails_monthly: 10000, sms_monthly: 500 },
  max: { royal_queries_monthly: UNLIMITED, emails_monthly: 50000, sms_monthly: 2000 },
}

// AppSumo lifetime tiers: email only, no Royal AI unless the Royalty Pro add-on is active.
export const APPSUMO: Record<string, ServerLimits> = {
  '1': { royal_queries_monthly: 0, emails_monthly: 500, sms_monthly: 0 },
  '2': { royal_queries_monthly: 0, emails_monthly: 2000, sms_monthly: 0 },
  '3': { royal_queries_monthly: 0, emails_monthly: 5000, sms_monthly: 0 },
}

// Royalty Pro add-on (LTD only): Growth-level Royal AI, +10,000 emails, 500 SMS.
export const ROYALTY_PRO = { royal_queries_monthly: 500, emails_monthly_bonus: 10000, sms_monthly: 500 }

/** Base limits for an organization row, mirroring getPlanLimits() in app/plan-limits.js. */
export function planLimits(org: PlanRow | null | undefined): ServerLimits {
  if (!org) return { ...FREE }
  switch (org.plan_type) {
    case 'appsumo_lifetime': {
      const base = { ...(APPSUMO[String(org.appsumo_tier ?? '')] || APPSUMO['1']) }
      if (org.has_royalty_pro) {
        base.royal_queries_monthly = ROYALTY_PRO.royal_queries_monthly
        base.emails_monthly = base.emails_monthly + ROYALTY_PRO.emails_monthly_bonus
        base.sms_monthly = ROYALTY_PRO.sms_monthly
      }
      return base
    }
    case 'subscription':
      // Same fallback as the browser: an unknown tier reads as legacy Pro.
      return { ...(SUBSCRIPTION[String(org.subscription_tier ?? '')] || SUBSCRIPTION.pro) }
    default:
      return { ...FREE }
  }
}

/** Limits with Super Admin overrides applied on top (organizations.plan_limits_override). */
export function orgLimits(org: PlanRow | null | undefined): ServerLimits {
  const base = planLimits(org)
  const o = org?.plan_limits_override
  if (o && typeof o === 'object') {
    for (const key of ['royal_queries_monthly', 'emails_monthly', 'sms_monthly'] as const) {
      const v = (o as Record<string, unknown>)[key]
      if (typeof v === 'number' && Number.isFinite(v)) base[key] = v
    }
  }
  return base
}

/**
 * May this org ask Royal another question this month? `used` counts the questions already asked.
 * Returns the limit too, so the 429 can say it.
 */
export function royalQuestionAllowed(org: PlanRow | null | undefined, used: number): { allowed: boolean; limit: number } {
  const limit = orgLimits(org).royal_queries_monthly
  if (limit === UNLIMITED) return { allowed: true, limit }
  return { allowed: (used || 0) < limit, limit }
}
