// Who gets a "confirm your email" reminder, and which one (confirm-reminder, 20261206000001).
// Pure, so tests run the real rules (tests/edge-functions/confirm-reminder-rules.test.js).
//
// An owner who signs up and never clicks the confirmation link gets nothing else from Royalty: the
// welcome waits for the confirmation. Two reminders at most: one an hour after sign-up, one a day
// after. None after three days, none to app members or staff, none twice.

export const CONFIRM_REMINDER_KEY = 'confirm_reminder'
export const REMINDER_WINDOW_MS = 72 * 60 * 60 * 1000
export const REMINDER_STAGES = [
  { stage: 1, after_ms: 60 * 60 * 1000 },
  { stage: 2, after_ms: 24 * 60 * 60 * 1000 },
] as const

export interface ReminderCandidate {
  user_id: string
  email: string | null
  created_at: string
  email_confirmed_at: string | null
  user_type?: string | null
}

// The stage to send now, or null. When both are due and neither was sent (a reminder run was
// missed), only the later one goes; once stage 2 has gone, stage 1 never does.
export function dueReminderStage(c: ReminderCandidate, sentStages: number[], now: number = Date.now()): 1 | 2 | null {
  if (!c.email || c.email_confirmed_at) return null
  const type = String(c.user_type ?? 'owner')
  if (type === 'app_member' || type === 'staff') return null

  const created = Date.parse(c.created_at)
  if (!Number.isFinite(created)) return null
  const age = now - created
  if (age < 0 || age > REMINDER_WINDOW_MS) return null

  const sent = new Set(sentStages)
  const highestSent = sentStages.length ? Math.max(...sentStages) : 0
  for (let i = REMINDER_STAGES.length - 1; i >= 0; i--) {
    const { stage, after_ms } = REMINDER_STAGES[i]
    if (age >= after_ms) {
      if (sent.has(stage) || highestSent >= stage) return null
      return stage
    }
  }
  return null
}

// A display name for an email body: no markup characters, one line, at most 60 characters.
export function reminderName(value: unknown): string {
  return String(value ?? '').replace(/[\r\n\t]/g, ' ').replace(/[<>&"']/g, '').replace(/\s+/g, ' ').trim().slice(0, 60)
}

export function reminderEmail(stage: 1 | 2, firstName: string, link: string): { subject: string; preheader: string; html: string } {
  const name = reminderName(firstName) || 'there'
  const safeLink = String(link).replace(/"/g, '%22')
  const subject = stage === 1
    ? 'One click to finish setting up Royalty'
    : `${name}, your Royalty account is waiting`
  const lead = stage === 1
    ? 'You started setting up Royalty a little while ago. Your account is ready, it just needs one click to confirm this is your email address.'
    : "You signed up for Royalty yesterday but haven't confirmed your email yet, so your loyalty app is still on hold."
  return {
    subject,
    preheader: 'Confirm your email and your loyalty app is ready to build.',
    html: `
      <h1 style="font-size:22px;font-weight:700;color:#18181b;margin:0 0 12px;letter-spacing:-0.3px;">Hi ${name},</h1>
      <p style="font-size:15px;color:#52525b;line-height:1.6;margin:0 0 16px;">${lead}</p>
      <p style="font-size:15px;color:#52525b;line-height:1.6;margin:0 0 24px;">
        The button below confirms your address and signs you in, straight to your dashboard.
      </p>
      <div style="text-align:center;margin:0 0 24px;">
        <a href="${safeLink}"
           style="display:inline-block;background:#7c3aed;color:#ffffff;padding:14px 36px;
                  border-radius:10px;font-size:15px;font-weight:600;text-decoration:none;
                  box-shadow:0 2px 8px rgba(124,58,237,0.3);letter-spacing:0.2px;">
          Confirm and Sign In
        </a>
      </div>
      <p style="font-size:13px;color:#71717a;line-height:1.6;margin:0 0 8px;">
        The link works once. If it has expired, sign in at royaltyapp.ai and choose "Resend email".
      </p>
      <p style="font-size:13px;color:#71717a;line-height:1.6;margin:0;">
        Didn't sign up for Royalty? Ignore this email and nothing happens.
      </p>
    `,
  }
}
