// Supabase Edge Function: confirm-reminder
// An owner who signs up and never clicks the confirmation link gets nothing else from Royalty (the
// welcome waits for the confirmation). This sends at most two reminders, an hour and a day after
// sign-up, each with a fresh sign-in link that also confirms the address (20261206000001).
//
// Called hourly by pg_cron ('confirm-reminder-hourly') with no key: verify_jwt = false, and the
// request is trusted for nothing. The function finds the due owners itself (confirm_reminder_candidates,
// service role only), each (owner, stage) is claimed once in the database (claim_confirm_reminder), so
// calling it again, or twice at once, sends nothing more.
//
// The switch is automation_sequences row 'confirm_reminder': is_active false = off; hold_sends true =
// record who would get which reminder (self_growth_log 'lifecycle_email_held') and send nothing.

import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { wrapEmail } from '../_shared/email-template.ts'
import { CONFIRM_REMINDER_KEY, dueReminderStage, reminderEmail, reminderName } from '../_shared/confirm-reminder-rules.ts'

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')
const supabaseUrl = Deno.env.get('SUPABASE_URL')!
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const FROM_EMAIL = 'Royalty <royal@royaltyapp.ai>'
const REDIRECT_TO = 'https://royaltyapp.ai/app/login.html'

function log(level: 'info' | 'warn' | 'error', message: string, context?: Record<string, unknown>): void {
  const entry = { level, message, timestamp: new Date().toISOString(), service: 'confirm-reminder', ...context }
  if (level === 'error') console.error(JSON.stringify(entry))
  else console.log(JSON.stringify(entry))
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    const supabase = createClient(supabaseUrl, supabaseServiceKey)

    const { data: seq } = await supabase
      .from('automation_sequences')
      .select('is_active, hold_sends')
      .eq('sequence_key', CONFIRM_REMINDER_KEY)
      .maybeSingle()
    if (!seq?.is_active) return json({ success: true, status: 'off' })
    const held = seq.hold_sends !== false

    const { data: candidates, error: candError } = await supabase.rpc('confirm_reminder_candidates')
    if (candError) {
      log('error', 'Could not list candidates', { error: candError.message })
      return json({ success: false, error: 'Could not list candidates' }, 500)
    }

    const now = Date.now()
    let sent = 0, heldCount = 0, failed = 0
    for (const c of candidates || []) {
      const stage = dueReminderStage(
        { user_id: c.user_id, email: c.email, created_at: c.created_at, email_confirmed_at: c.email_confirmed_at, user_type: c.user_type },
        (c.sent_stages || []).map(Number),
        now,
      )
      if (!stage) continue

      const { data: claimed, error: claimError } = await supabase.rpc('claim_confirm_reminder', {
        p_user_id: c.user_id, p_stage: stage, p_held: held,
      })
      if (claimError) {
        log('error', 'Claim failed', { error: claimError.message, user_id: c.user_id, stage })
        continue
      }
      if (!claimed) continue // held before (already logged), or another run has it

      if (held) {
        heldCount++
        await supabase.from('self_growth_log').insert({
          action_type: 'lifecycle_email_held',
          description: `Held (sending is off): confirm_reminder ${stage} to ${c.email}`,
          status: 'skipped',
          outcome: `UPDATE automation_sequences SET hold_sends = false WHERE sequence_key = '${CONFIRM_REMINDER_KEY}' sends it`,
          metadata: { type: 'confirm_reminder', stage, user_id: c.user_id, email: c.email },
        })
        continue
      }

      // A sign-in link: opening it confirms the address (an unconfirmed user) and signs them in.
      const { data: link, error: linkError } = await supabase.auth.admin.generateLink({
        type: 'magiclink',
        email: c.email,
        options: { redirectTo: REDIRECT_TO },
      })
      const actionLink = link?.properties?.action_link
      let resendId: string | null = null
      let error: string | null = null
      if (linkError || !actionLink) {
        error = `generateLink: ${linkError?.message || 'no link'}`
      } else if (!RESEND_API_KEY) {
        error = 'RESEND_API_KEY is not set'
      } else {
        const email = reminderEmail(stage, reminderName(c.first_name), actionLink)
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${RESEND_API_KEY}` },
          body: JSON.stringify({
            from: FROM_EMAIL,
            to: [c.email],
            subject: email.subject,
            html: wrapEmail(email.html, { preheader: email.preheader }),
          }),
        })
        const body = await res.json().catch(() => ({}))
        if (res.ok && body?.id) resendId = String(body.id)
        else error = `Resend ${res.status}: ${body?.message || 'send failed'}`
      }

      await supabase.from('confirm_reminders')
        .update({ status: error ? 'failed' : 'sent', resend_id: resendId, error, updated_at: new Date().toISOString() })
        .eq('user_id', c.user_id)
        .eq('stage', stage)
      await supabase.from('self_growth_log').insert({
        action_type: 'lifecycle_email_sent',
        description: `${error ? 'Failed' : 'Sent'} confirm_reminder ${stage} to ${c.email}`,
        status: error ? 'failed' : 'completed',
        metadata: { type: 'confirm_reminder', stage, user_id: c.user_id, email: c.email, resend_id: resendId, error },
      })
      if (error) { failed++; log('error', 'Reminder failed', { user_id: c.user_id, stage, error }) }
      else { sent++; log('info', 'Reminder sent', { user_id: c.user_id, stage }) }
    }

    return json({ success: true, status: held ? 'held' : 'live', candidates: (candidates || []).length, sent, held: heldCount, failed })
  } catch (e) {
    log('error', 'Unhandled error', { error: String(e) })
    return json({ success: false, error: 'Internal error' }, 500)
  }
})
