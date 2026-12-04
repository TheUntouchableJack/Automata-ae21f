// The owner welcome, asked for without a key (20261204000001).
//
// The database holds no service-role key, so the two auth.users triggers (handle_new_user for an owner
// created already confirmed, send_owner_welcome_on_confirm when an owner confirms) call
// smb-lifecycle-email with only { type: 'welcome', user_id }. Such a call is trusted for nothing but
// that user id: the user must be an owner (not an app member or staff), confirmed in the last 10
// minutes, and never sent a welcome before. The address and name come from Auth, never the request.
// Anything else stays service-role only.

export const KEYLESS_WELCOME_MAX_AGE_MS = 10 * 60 * 1000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type KeylessWelcome =
  | { ok: true; type: 'welcome'; email: string; first_name: string; user_id: string }
  | { ok: false; status: number; error: string }

// A display name for an email body: no markup characters, one line, at most 60 characters.
export function plainName(value: unknown): string {
  return String(value ?? '').replace(/[<>&"'\r\n\t]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60)
}

// deno-lint-ignore no-explicit-any
export async function checkKeylessWelcome(supabase: any, body: any, now: number = Date.now()): Promise<KeylessWelcome> {
  const refuse = (status: number, error: string): KeylessWelcome => ({ ok: false, status, error })

  if (body?.type !== 'welcome') return refuse(403, 'Service role only')
  const userId = String(body?.user_id ?? '')
  if (!UUID_RE.test(userId)) return refuse(403, 'Service role only')

  const { data, error } = await supabase.auth.admin.getUserById(userId)
  const user = data?.user
  if (error || !user || !user.email) return refuse(403, 'Unknown user')

  const meta = (user.user_metadata ?? {}) as Record<string, unknown>
  const userType = String(meta.user_type ?? 'owner')
  if (userType === 'app_member' || userType === 'staff') return refuse(403, 'Not an owner')

  const confirmedAt = Date.parse(user.email_confirmed_at ?? '')
  // A minute of clock skew either way; older than 10 minutes is not this confirmation.
  if (!Number.isFinite(confirmedAt) || now - confirmedAt > KEYLESS_WELCOME_MAX_AGE_MS || confirmedAt - now > 60_000) {
    return refuse(409, 'Not a new confirmation')
  }

  const { data: sent, error: sentError } = await supabase
    .from('self_growth_log')
    .select('id')
    .eq('action_type', 'lifecycle_email_sent')
    .eq('status', 'completed')
    .eq('metadata->>type', 'welcome')
    .eq('metadata->>user_id', userId)
    .limit(1)
  if (sentError) return refuse(500, 'Could not check earlier welcomes')
  if (Array.isArray(sent) && sent.length > 0) return refuse(409, 'Welcome already sent')

  return { ok: true, type: 'welcome', email: user.email, first_name: plainName(meta.first_name), user_id: userId }
}
