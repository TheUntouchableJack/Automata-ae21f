// What happens to an outreach email that failed to send (send-approved-outreach, 2026-12-04).
//
// A failed send used to go back to 'draft', and the 30-minute batch picks up every draft past its veto
// window, so a bad address was retried forever (test-signup@example.com: ~200 failures a day for three
// months). Now:
//   - Resend 422 (the address or a field is invalid) stops at once: 'bounced'.
//   - Anything else (rate limit, Resend down, a network error, a key problem) goes back to 'approved',
//     which the next batch sends (every item is approved by the time it is sent: by Jay, or by the batch
//     once its veto window ends), at most OUTREACH_MAX_ATTEMPTS times in all, then 'bounced'. ('draft'
//     only came back round if veto_window_ends was set and past.)
// Attempts are counted from self_growth_log 'outreach_failed' rows for the item. If that count cannot be
// read, the item stops: never sending is safer than sending forever.

export const OUTREACH_MAX_ATTEMPTS = 5

export type OutreachFailureStatus = 'approved' | 'bounced'

// attempt = this failure's number (1 for the first failure).
export function statusAfterFailure(httpStatus: number | null, attempt: number): OutreachFailureStatus {
  if (httpStatus === 422) return 'bounced'
  return attempt >= OUTREACH_MAX_ATTEMPTS ? 'bounced' : 'approved'
}

// deno-lint-ignore no-explicit-any
export async function recordOutreachFailure(
  supabase: any,
  item: { id: string; target_email: string },
  error: string,
  httpStatus: number | null,
): Promise<{ status: OutreachFailureStatus; attempt: number }> {
  const { count, error: countError } = await supabase
    .from('self_growth_log')
    .select('id', { count: 'exact', head: true })
    .eq('action_type', 'outreach_failed')
    .eq('metadata->>outreach_id', item.id)

  const attempt = countError || typeof count !== 'number' ? OUTREACH_MAX_ATTEMPTS : count + 1
  const status = statusAfterFailure(httpStatus, attempt)
  const outcome = status === 'bounced'
    ? (httpStatus === 422 ? `Address rejected, not retried: ${error}` : `Stopped after ${attempt} failed attempts: ${error}`)
    : `Send failed (attempt ${attempt} of ${OUTREACH_MAX_ATTEMPTS}), retrying next batch: ${error}`

  await supabase.from('outreach_queue').update({ status, outcome }).eq('id', item.id)

  await supabase.from('self_growth_log').insert({
    action_type: 'outreach_failed',
    description: `Failed to send outreach to ${item.target_email}: ${error}`,
    status: 'failed',
    metadata: { outreach_id: item.id, error, http_status: httpStatus, attempt, next_status: status },
  })

  return { status, attempt }
}
