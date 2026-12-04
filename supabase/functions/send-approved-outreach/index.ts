// Supabase Edge Function: send-approved-outreach
// Sends emails from outreach_queue that are approved or past their veto window.
//
// Two modes:
//   Single:  POST { outreach_id: "uuid" }  — send one specific item immediately
//   Batch:   POST {}                        — process all pending approved items
//
// Called from:
//   - ceo.js immediately after Jay clicks "Approve & Send" (single mode)
//   - Cron every 30 min to auto-send veto-window-expired drafts (batch mode)

import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { wrapEmail } from '../_shared/email-template.ts'
import { recordOutreachFailure } from '../_shared/outreach-failure.ts'

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')
const supabaseUrl = Deno.env.get('SUPABASE_URL')!
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const FROM_EMAIL = 'Royal <royal@royaltyapp.ai>'

function log(level: 'info' | 'warn' | 'error', message: string, context?: Record<string, unknown>): void {
  const entry = { level, message, timestamp: new Date().toISOString(), service: 'send-approved-outreach', ...context }
  if (level === 'error') console.error(JSON.stringify(entry))
  else console.log(JSON.stringify(entry))
}

const PROD_ORIGINS = [
  'https://royaltyapp.ai',
  'https://www.royaltyapp.ai',
]

const DEV_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:5175',
  'http://localhost:5176',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:5174',
  'http://127.0.0.1:5175',
  'http://127.0.0.1:5176',
]

const ALLOWED_ORIGINS = Deno.env.get('ENVIRONMENT') === 'production'
  ? PROD_ORIGINS
  : [...PROD_ORIGINS, ...DEV_ORIGINS]

function getCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') || ''
  if (!origin || !ALLOWED_ORIGINS.includes(origin)) {
    return {
      'Access-Control-Allow-Origin': '',
      'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
    }
  }
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  }
}

// ============================================================================
// RESEND
// ============================================================================

async function sendEmail(
  to: string,
  subject: string,
  html: string,
  text: string
): Promise<{ success: boolean; messageId?: string; error?: string; httpStatus?: number | null }> {
  if (!RESEND_API_KEY) {
    log('info', 'Stub: would send email', { to })
    return { success: true, messageId: 'stub-' + Date.now() }
  }

  let response: Response
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${RESEND_API_KEY}`,
      },
      body: JSON.stringify({
        from: FROM_EMAIL,
        to,
        subject,
        html,
        text,
      }),
    })
  } catch (err) {
    // A network error: one failed attempt for this item, not a failed batch.
    return { success: false, error: `Network error: ${String((err as Error)?.message ?? err).slice(0, 200)}`, httpStatus: null }
  }

  if (!response.ok) {
    const err = await response.text()
    return { success: false, error: `Resend ${response.status}: ${err.slice(0, 200)}`, httpStatus: response.status }
  }

  const data = await response.json()
  return { success: true, messageId: data.id }
}

// ============================================================================
// SEND ONE ITEM
// ============================================================================

interface OutreachItem {
  id: string
  target_email: string
  target_name: string | null
  subject: string | null
  body_html: string
  body_text: string | null
  status: string
  veto_window_ends: string | null
}

async function sendItem(
  supabase: ReturnType<typeof createClient>,
  item: OutreachItem
): Promise<{ success: boolean; error?: string }> {
  const subject = item.subject || `A message from Royal at Royalty`
  const html = wrapEmail(item.body_html)
  const text = item.body_text || item.body_html.replace(/<[^>]+>/g, '')

  const result = await sendEmail(item.target_email, subject, html, text)

  if (result.success) {
    const { error } = await supabase
      .from('outreach_queue')
      .update({
        status: 'sent',
        sent_at: new Date().toISOString(),
        outcome: result.messageId ? `Delivered via Resend (id: ${result.messageId})` : 'Sent (stub)',
      })
      .eq('id', item.id)

    if (error) {
      log('error', 'DB update failed after send', { error: error.message })
    }

    await supabase.from('self_growth_log').insert({
      action_type: 'outreach_sent',
      description: `Sent outreach email to ${item.target_name || item.target_email}: "${subject}"`,
      status: 'completed',
      metadata: { outreach_id: item.id, to: item.target_email, resend_id: result.messageId },
    })

    return { success: true }
  } else {
    // A bad address stops now; anything else retries, OUTREACH_MAX_ATTEMPTS times in all (../_shared/outreach-failure.ts).
    const error = result.error || 'Unknown send error'
    const { status, attempt } = await recordOutreachFailure(supabase, item, error, result.httpStatus ?? null)
    log('warn', 'Outreach send failed', { outreach_id: item.id, attempt, next_status: status, error })
    return { success: false, error }
  }
}

// ============================================================================
// MAIN HANDLER
// ============================================================================

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) })
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405, headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' }
    })
  }

  // Auth: accept service role (cron) or admin JWT (CEO dashboard)
  const authHeader = req.headers.get('Authorization') || ''
  const token = authHeader.replace('Bearer ', '')

  const supabase = createClient(supabaseUrl, supabaseServiceKey)

  // For non-service-role calls, verify the user is admin
  if (token && token !== supabaseServiceKey) {
    const { data: { user }, error: authErr } = await supabase.auth.getUser(token)
    if (authErr || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' }
      })
    }
    const { data: profile } = await supabase
      .from('profiles').select('is_admin').eq('id', user.id).single()
    if (!profile?.is_admin) {
      return new Response(JSON.stringify({ error: 'Admin only' }), {
        status: 403, headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' }
      })
    }
  }

  let body: Record<string, unknown> = {}
  try { body = await req.json() } catch { /* no body = batch mode */ }

  const outreachId = body.outreach_id as string | undefined

  if (outreachId) {
    // ── Single mode: send one specific item ─────────────────────────────
    const { data: item, error } = await supabase
      .from('outreach_queue')
      .select('id, target_email, target_name, subject, body_html, body_text, status, veto_window_ends')
      .eq('id', outreachId)
      .in('status', ['approved', 'draft'])
      .single()

    if (error || !item) {
      return new Response(JSON.stringify({ success: false, error: 'Outreach item not found or already sent' }), {
        status: 404, headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' }
      })
    }

    const result = await sendItem(supabase, item as OutreachItem)
    return new Response(JSON.stringify(result), {
      headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' }
    })

  } else {
    // ── Batch mode: process all approved + auto-approved expired drafts ──
    const now = new Date().toISOString()

    const { data: approvedItems } = await supabase
      .from('outreach_queue')
      .select('id, target_email, target_name, subject, body_html, body_text, status, veto_window_ends')
      .eq('status', 'approved')
      .limit(20)

    const { data: expiredItems } = await supabase
      .from('outreach_queue')
      .select('id, target_email, target_name, subject, body_html, body_text, status, veto_window_ends')
      .eq('status', 'draft')
      .lt('veto_window_ends', now)
      .limit(20)

    const items = [...(approvedItems || []), ...(expiredItems || [])] as OutreachItem[]

    if (items.length === 0) {
      return new Response(JSON.stringify({ success: true, sent: 0, message: 'No items to send' }), {
        headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' }
      })
    }

    // Auto-approve the expired drafts before sending
    const expiredIds = (expiredItems || []).map((i: OutreachItem) => i.id)
    if (expiredIds.length > 0) {
      await supabase
        .from('outreach_queue')
        .update({ status: 'approved', approved_by: 'auto-veto-expired' })
        .in('id', expiredIds)
    }

    let sent = 0
    let failed = 0
    const errors: string[] = []

    for (const item of items) {
      const result = await sendItem(supabase, item)
      if (result.success) {
        sent++
      } else {
        failed++
        errors.push(`${item.target_email}: ${result.error}`)
      }
    }

    log('info', 'Batch complete', { sent, failed })

    return new Response(
      JSON.stringify({ success: true, sent, failed, errors: errors.slice(0, 5) }),
      { headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' } }
    )
  }
})
