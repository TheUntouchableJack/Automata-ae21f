// The owner email drips (onboarding, win_back), run nightly by royalty-self-growth. Moved here from that
// function so tests run it against a fake client (tests/edge-functions/drip-processor.test.js).
//
// Every claim a run takes is released at the end of the run, whatever happened to the row, and claims
// older than STALE_CLAIM_MS are taken back first. Until 2026-12-06 a row left with `continue` (not due
// yet, or sent too recently) kept its claim forever, and only unclaimed rows were ever claimed: no
// onboarding email ever went past the welcome. Timing rules: ./drip-rules.ts.
//
// A sequence with hold_sends records who would get which email (self_growth_log 'lifecycle_email_held',
// once per org and email) and sends nothing (20261206000001). Test orgs (is_internal) never get a drip.
// An owner who hasn't confirmed their email can't sign in, so their drip waits (confirm-reminder is
// theirs).

import { decideDripStep, stepsFromDefinitions, STALE_CLAIM_MS, type DripStep } from './drip-rules.ts'
import { CONFIRM_REMINDER_KEY } from './confirm-reminder-rules.ts'

// deno-lint-ignore no-explicit-any
type Client = any
type LogFn = (level: 'info' | 'warn' | 'error', message: string, context?: Record<string, unknown>) => void

export interface DripOptions {
  isPaused: boolean
  instanceId: string
  supabaseUrl: string
  serviceKey: string
  log?: LogFn
  now?: () => number
  fetch?: typeof fetch
}

interface DripStateRow {
  id: string
  organization_id: string
  current_step: number
  started_at: string
  last_sent_at: string | null
}

// Returns how many emails were sent.
export async function processDripSequences(supabase: Client, opts: DripOptions): Promise<number> {
  const log: LogFn = opts.log || (() => {})
  const now = opts.now || Date.now
  let emailsSent = 0

  const { data: sequences } = await supabase
    .from('automation_sequences')
    .select('sequence_key, steps, hold_sends')
    .eq('is_active', true)
  if (!sequences || sequences.length === 0) return 0

  for (const seq of sequences) {
    // The confirm-email reminder has its own hourly function (confirm-reminder) and no state rows.
    if (seq.sequence_key === CONFIRM_REMINDER_KEY) continue
    const held = seq.hold_sends === true

    const { data: defSteps } = await supabase
      .from('automation_definitions')
      .select('sequence_step, template_key, delay_minutes, target_filter, is_enabled')
      .eq('sequence_key', seq.sequence_key)
      .not('sequence_step', 'is', null)
      .order('sequence_step')
    const steps = stepsFromDefinitions(defSteps, seq.steps)

    // Take back claims a crashed run left behind, then claim this run's rows.
    await supabase
      .from('automation_sequence_state')
      .update({ processing_instance: null, processing_started_at: null })
      .eq('sequence_key', seq.sequence_key)
      .is('completed_at', null)
      .lt('processing_started_at', new Date(now() - STALE_CLAIM_MS).toISOString())
    await supabase
      .from('automation_sequence_state')
      .update({ processing_instance: opts.instanceId, processing_started_at: new Date(now()).toISOString() })
      .eq('sequence_key', seq.sequence_key)
      .is('completed_at', null)
      .is('processing_instance', null)

    const { data: states } = await supabase
      .from('automation_sequence_state')
      .select('id, organization_id, current_step, started_at, last_sent_at')
      .eq('sequence_key', seq.sequence_key)
      .eq('processing_instance', opts.instanceId)
      .is('completed_at', null)
      .limit(50)

    try {
      for (const state of states || []) {
        try {
          emailsSent += await processDripState(supabase, seq.sequence_key, steps, state, { ...opts, held, log, now })
        } catch (err) {
          log('error', 'Drip row failed', { error: String(err), org: state.organization_id, sequence: seq.sequence_key })
        }
      }
    } finally {
      // Every claim this run holds, due or not: tomorrow's run must be able to take them.
      await supabase
        .from('automation_sequence_state')
        .update({ processing_instance: null, processing_started_at: null })
        .eq('sequence_key', seq.sequence_key)
        .eq('processing_instance', opts.instanceId)
    }
  }

  return emailsSent
}

// One owner's row: pass over steps that don't apply, send (or hold, or plan) the one that is due.
// At most one email per row per run. Returns 1 when an email was sent.
async function processDripState(
  supabase: Client,
  sequenceKey: string,
  steps: DripStep[],
  state: DripStateRow,
  opts: DripOptions & { held: boolean; log: LogFn; now: () => number },
): Promise<number> {
  const { log, now } = opts

  const { data: org } = await supabase
    .from('organizations')
    .select('is_internal')
    .eq('id', state.organization_id)
    .maybeSingle()
  if (!org || org.is_internal) {
    await supabase.from('automation_sequence_state')
      .update({ completed_at: new Date(now()).toISOString() })
      .eq('id', state.id)
    return 0
  }

  let currentStep = state.current_step
  const saveStep = async () => {
    if (currentStep !== state.current_step) {
      await supabase.from('automation_sequence_state').update({ current_step: currentStep }).eq('id', state.id)
    }
  }

  for (let guard = 0; guard < 20; guard++) {
    const decision = decideDripStep(steps, { ...state, current_step: currentStep }, now())
    if (decision.kind === 'complete') {
      await supabase.from('automation_sequence_state')
        .update({ completed_at: new Date(now()).toISOString(), current_step: currentStep })
        .eq('id', state.id)
      return 0
    }
    if (decision.kind === 'wait') {
      await saveStep()
      return 0
    }

    const step = decision.step
    const skip = decision.kind === 'skip' ||
      (step.skip_condition ? await checkSkipCondition(supabase, state.organization_id, step.skip_condition) : false)
    if (skip) {
      log('info', `Drip: step ${step.step} (${step.template_key}) does not apply`, { org: state.organization_id, sequence: sequenceKey })
      // Best-effort record for the lifecycle view (as before); the step moves on either way.
      try {
        await supabase.rpc('array_append_int', {
          p_table: 'automation_sequence_state', p_id: state.id, p_column: 'skipped_steps', p_value: step.step,
        })
      } catch { /* no such RPC: fine */ }
      currentStep = step.step
      continue
    }

    // Due, and it applies.
    await saveStep()

    const { data: membership } = await supabase
      .from('organization_members')
      .select('user_id, profiles(email, first_name)')
      .eq('organization_id', state.organization_id)
      .eq('role', 'owner')
      .limit(1)
      .maybeSingle()
    const profile = membership?.profiles
      ? (Array.isArray(membership.profiles) ? membership.profiles[0] : membership.profiles) as { email: string | null; first_name: string | null }
      : null
    if (!membership?.user_id || !profile?.email) return 0

    const { data: authUser } = await supabase.auth.admin.getUserById(membership.user_id)
    if (!authUser?.user?.email_confirmed_at) return 0

    const ownerEmail = profile.email
    const firstName = profile.first_name || ''

    if (opts.held) {
      const { data: already } = await supabase
        .from('self_growth_log')
        .select('id')
        .eq('action_type', 'lifecycle_email_held')
        .eq('metadata->>type', step.template_key)
        .eq('metadata->>org_id', state.organization_id)
        .limit(1)
      if (!already || already.length === 0) {
        await supabase.from('self_growth_log').insert({
          action_type: 'lifecycle_email_held',
          description: `Held (sending is off): ${step.template_key} to ${ownerEmail}`,
          status: 'skipped',
          outcome: `UPDATE automation_sequences SET hold_sends = false WHERE sequence_key = '${sequenceKey}' sends it`,
          metadata: { type: step.template_key, sequence_key: sequenceKey, step: step.step, org_id: state.organization_id, user_id: membership.user_id, email: ownerEmail },
        })
      }
      return 0
    }

    if (opts.isPaused) {
      await supabase.from('self_growth_log').insert({
        action_type: 'sequence_step_planned',
        description: `Would send onboarding step ${step.step} (${step.template_key}) to ${ownerEmail}`,
        status: 'pending_approval',
        metadata: { org_id: state.organization_id, step: step.step, template: step.template_key },
      })
      return 0
    }

    const doFetch = opts.fetch || fetch
    const response = await doFetch(`${opts.supabaseUrl}/functions/v1/smb-lifecycle-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${opts.serviceKey}` },
      body: JSON.stringify({ type: step.template_key, email: ownerEmail, first_name: firstName, user_id: membership.user_id }),
    })
    const result = await response.json().catch(() => ({}))

    if (result.success && !result.skipped) {
      await supabase.from('automation_sequence_state')
        .update({ current_step: step.step, last_sent_at: new Date(now()).toISOString() })
        .eq('id', state.id)
      log('info', `Sent drip step ${step.step}`, { template: step.template_key, sequence: sequenceKey, org: state.organization_id })
      return 1
    }
    if (result.skipped) {
      log('info', `Drip step ${step.step} skipped: ${result.reason || result.error}`, { org: state.organization_id })
      await supabase.from('automation_sequence_state').update({ current_step: step.step }).eq('id', state.id)
    } else {
      log('error', `Drip step ${step.step} failed`, { org: state.organization_id, status: response.status, error: result.error })
    }
    return 0
  }
  return 0
}

export async function checkSkipCondition(supabase: Client, orgId: string, condition: string): Promise<boolean> {
  switch (condition) {
    case 'has_customer_app': {
      const { count } = await supabase
        .from('customer_apps')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .is('deleted_at', null)
      return (count || 0) > 0
    }
    case 'has_published_app': {
      const { count } = await supabase
        .from('customer_apps')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .eq('is_published', true)
        .is('deleted_at', null)
      return (count || 0) > 0
    }
    case 'has_used_ai': {
      const { count } = await supabase
        .from('ai_prompts')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
      return (count || 0) > 0
    }
    case 'has_customers':
    case 'has_ten_members': {
      const { data: apps } = await supabase
        .from('customer_apps')
        .select('id')
        .eq('organization_id', orgId)
        .limit(1)
      if (!apps || apps.length === 0) return false
      const { count } = await supabase
        .from('app_members')
        .select('id', { count: 'exact', head: true })
        .eq('app_id', apps[0].id)
        .is('deleted_at', null)
      return condition === 'has_customers' ? (count || 0) > 0 : (count || 0) >= 10
    }
    case 'has_resubscribed': {
      const { data: org } = await supabase
        .from('organizations')
        .select('subscription_status')
        .eq('id', orgId)
        .single()
      return org?.subscription_status === 'active'
    }
    default:
      return false
  }
}
