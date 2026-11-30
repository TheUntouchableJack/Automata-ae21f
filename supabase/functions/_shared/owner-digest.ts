// The weekly digest goes to the business OWNER, never to their customers
// (plan smooth-pondering-quill, Round A, 2026-11-30).
//
// Before: royal-ai-autonomous queued the digest as an app_message_batches row with segment 'custom'
// and member_ids [], and message-sender reads an unknown segment as "every member", so the owner's
// automation report would have gone to every customer of the app. (It never fired: no digest had
// been generated in prod. Round B gives every app automations, so it would have.)
// Now the digest is emailed straight to the owner through Resend; no message batch is created.
//
// Pure apart from the injected supabase client and sender, so vitest can drive it with fakes.

import { wrapEmail } from './email-template.ts'
import type { OwnerEmail, OwnerEmailResult } from './owner-email.ts'

export interface DigestDeps {
  send: (email: OwnerEmail) => Promise<OwnerEmailResult>
  log?: (level: 'info' | 'warn' | 'error', message: string, context?: Record<string, unknown>) => void
}

export interface DigestResult {
  success: boolean
  error?: string
  data?: Record<string, unknown>
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** The plain-text digest as email HTML: escaped, one paragraph per blank-line block. */
export function digestHtml(text: string): string {
  const paras = text.split(/\n{2,}/).map((p) =>
    `<p style="font-size:15px;color:#3f3f46;line-height:1.6;margin:0 0 16px;">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`
  )
  return wrapEmail(paras.join('\n'), { preheader: 'Your weekly Royalty report' })
}

/** Build the owner's digest email (no I/O). */
export function buildOwnerDigest(args: {
  ownerEmail: string
  ownerName: string
  digestData: Record<string, unknown>
  learnings: string[]
  weekStart: string
  weekEnd: string
}): OwnerEmail {
  const text = formatDigestEmail(args.digestData, args.ownerName, args.learnings)
  return {
    to: args.ownerEmail,
    subject: `Weekly Automation Report: ${args.weekStart} - ${args.weekEnd}`,
    html: digestHtml(text),
  }
}

/**
 * Execute a send_weekly_digest action: find the org's owner, email them the digest, and mark the
 * week's snapshot sent only when the email went out.
 */
export async function sendWeeklyDigest(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  payload: Record<string, unknown>,
  organizationId: string,
  deps: DigestDeps
): Promise<DigestResult> {
  const log = deps.log || (() => {})
  const digestData = payload.digest_data as Record<string, unknown>
  const weekStart = payload.week_start as string
  const weekEnd = payload.week_end as string

  if (!digestData) {
    return { success: false, error: 'No digest data provided' }
  }

  const { data: owner, error: ownerError } = await supabase
    .from('organization_members')
    .select('profiles!inner(id, email, first_name)')
    .eq('organization_id', organizationId)
    .eq('role', 'owner')
    .limit(1)
    .maybeSingle()

  const ownerEmail = owner?.profiles?.email as string | undefined
  if (ownerError || !ownerEmail) {
    log('warn', 'Owner email not found for digest', { organizationId, error: ownerError?.message })
    return { success: false, error: 'Owner email not found' }
  }
  const ownerName = (owner.profiles.first_name as string) || 'there'

  // "What Royal learned this week": newest active facts, preferring
  // conversation/research/integration over inferred outcome noise.
  const learnings = await loadRecentLearnings(supabase, organizationId, 3)

  const email = buildOwnerDigest({ ownerEmail, ownerName, digestData, learnings, weekStart, weekEnd })
  const sent = await deps.send(email)
  if (!sent.success) {
    log('error', 'Weekly digest email failed', { organizationId, error: sent.error })
    return { success: false, error: sent.error || 'Digest email failed' }
  }

  await supabase
    .from('weekly_digest_snapshots')
    .update({
      digest_sent_at: new Date().toISOString(),
      digest_channel: 'email'
    })
    .eq('organization_id', organizationId)
    .eq('week_start', weekStart)

  log('info', 'Weekly digest emailed to the owner', { organizationId, messageId: sent.messageId })

  return {
    success: true,
    data: {
      message_id: sent.messageId,
      recipient: ownerEmail,
      week_start: weekStart,
      week_end: weekEnd
    }
  }
}

/**
 * Load the newest active learnings for the weekly digest.
 * Prefers conversation/research/integration facts over inferred outcome noise,
 * falling back to inferred facts only if there aren't enough of the former.
 */
export async function loadRecentLearnings(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  organizationId: string,
  limit: number
): Promise<string[]> {
  try {
    const { data, error } = await supabase
      .from('business_knowledge')
      .select('fact, source_type, created_at')
      .eq('organization_id', organizationId)
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(20)

    if (error || !data) {
      if (error) console.warn('Failed to load digest learnings', { organizationId, error: error.message })
      return []
    }

    // Preferred sources first (stable within group by created_at DESC from query).
    type Fact = { fact: unknown; source_type: string | null }
    const rows = data as Fact[]
    const preferred = rows.filter((r) => r.source_type !== 'inferred')
    const inferred = rows.filter((r) => r.source_type === 'inferred')
    return [...preferred, ...inferred]
      .slice(0, limit)
      .map((r) => String(r.fact))
      .filter(Boolean)
  } catch (e) {
    console.warn('Error loading digest learnings', { organizationId, error: String(e) })
    return []
  }
}

/**
 * Format digest email content
 */
export function formatDigestEmail(
  digest: Record<string, unknown>,
  firstName: string,
  learnings: string[] = []
): string {
  const topPerformers = (digest.top_performers as Array<Record<string, unknown>>) || []
  const underperformers = (digest.underperformers as Array<Record<string, unknown>>) || []
  const newlyPaused = (digest.newly_paused as Array<Record<string, unknown>>) || []
  const recoveryCandidates = (digest.recovery_candidates as Array<Record<string, unknown>>) || []

  let body = `Hi ${firstName},\n\n`
  body += `Here's your weekly automation performance summary for ${digest.week_start} to ${digest.week_end}.\n\n`

  // The dashboard's "What Royal did this week" (royal_week_summary), first: what the owner cares about.
  const week = digest.week as Record<string, unknown> | undefined
  if (week && typeof week === 'object') {
    const n = (v: unknown) => Number(v) || 0
    body += `=== WHAT ROYAL DID THIS WEEK ===\n`
    body += `Messages sent: ${n(week.messages_sent)}\n`
    body += `Bonus points given: ${n(week.bonus_points)}\n`
    body += `Customers who came back: ${n(week.came_back)}\n\n`
  }

  body += `=== OVERVIEW ===\n`
  body += `Total Automations: ${digest.total_automations}\n`
  body += `Active: ${digest.active_automations} | Paused: ${digest.paused_automations}\n`
  body += `Messages Sent: ${digest.total_messages_sent || 0}\n`
  body += `Avg Open Rate: ${(digest.avg_open_rate as number)?.toFixed(1) || 0}%\n\n`

  if (topPerformers.length > 0) {
    body += `=== TOP PERFORMERS ===\n`
    topPerformers.forEach((p) => {
      body += `- ${p.name}: ${p.open_rate_pct}% open rate (${p.total_sent} sent)\n`
    })
    body += `\n`
  }

  if (underperformers.length > 0) {
    body += `=== NEEDS ATTENTION ===\n`
    underperformers.forEach((u) => {
      const issue = u.issue === 'high_bounce' ? 'high bounce rate' : 'low open rate'
      body += `- ${u.name}: ${issue} (${u.open_rate_pct}% opens, ${u.bounce_rate_pct}% bounces)\n`
    })
    body += `\n`
  }

  if (newlyPaused.length > 0) {
    body += `=== AUTO-PAUSED THIS WEEK ===\n`
    newlyPaused.forEach((p) => {
      body += `- ${p.name}: ${p.reason}\n`
    })
    body += `\n`
  }

  if (recoveryCandidates.length > 0) {
    body += `=== RECOVERY CANDIDATES ===\n`
    body += `These automations have been paused for 7+ days and may be ready to try again:\n`
    recoveryCandidates.forEach((r) => {
      body += `- ${r.name} (paused ${r.days_paused} days)\n`
    })
    body += `\n`
  }

  if (learnings.length > 0) {
    body += `=== WHAT ROYAL LEARNED THIS WEEK ===\n`
    learnings.forEach((fact) => {
      body += `- ${fact}\n`
    })
    body += `\n`
  }

  body += `View full details in your Intelligence dashboard.\n\n`
  body += `- Your Royalty AI`

  return body
}
