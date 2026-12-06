// The owner email drips' timing rules (royalty-self-growth processOnboardingSequences), kept pure so
// tests run the real code (tests/edge-functions/drip-rules.test.js).
//
// Found 2026-12-06: the nightly job claimed every new owner's onboarding row on its first run, then
// left it with `continue` (the welcome counts as "sent today", so the 20-hour gap wasn't up) without
// releasing the claim. Claims were only taken where none was held, so no onboarding row ever moved
// past step 1, from July on. The step delays had also become 0 when the steps moved to
// automation_definitions. The job now releases every claim it holds at the end of a run, takes back
// claims older than an hour, and reads each step's delay again (20261206000001).

export const MIN_HOURS_BETWEEN_SENDS = 20
export const STALE_CLAIM_MS = 60 * 60 * 1000

export interface DripStep {
  step: number
  template_key: string
  delay_hours: number
  skip_condition: string | null
  enabled: boolean
}

export interface DripState {
  current_step: number
  started_at: string
  last_sent_at: string | null
}

export type DripDecision =
  | { kind: 'complete' }
  | { kind: 'wait'; reason: 'not_due' | 'too_soon' }
  | { kind: 'skip'; step: DripStep; reason: 'disabled' }
  | { kind: 'due'; step: DripStep }

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>

// Step definitions from automation_definitions when it has any for the sequence, else the sequence's
// own steps JSON. A definition's delay is delay_minutes, else target_filter.delay_hours, else 0.
export function stepsFromDefinitions(defs: Row[] | null | undefined, fallback: Row[] | null | undefined): DripStep[] {
  if (Array.isArray(defs) && defs.length > 0) {
    return defs
      .map((d) => {
        const filter = (d.target_filter ?? {}) as Row
        const minutes = Number(d.delay_minutes) || 0
        const hours = minutes > 0 ? minutes / 60 : Number(filter.delay_hours) || 0
        return {
          step: Number(d.sequence_step),
          template_key: String(d.template_key ?? ''),
          delay_hours: hours,
          skip_condition: typeof filter.skip_condition === 'string' ? filter.skip_condition : null,
          enabled: d.is_enabled !== false,
        }
      })
      .sort((a, b) => a.step - b.step)
  }
  return (Array.isArray(fallback) ? fallback : [])
    .map((s) => ({
      step: Number(s.step),
      template_key: String(s.template_key ?? ''),
      delay_hours: Number(s.delay_hours) || 0,
      skip_condition: typeof s.skip_condition === 'string' ? s.skip_condition : null,
      enabled: s.enabled !== false,
    }))
    .sort((a, b) => a.step - b.step)
}

// What to do with one owner's drip row now. Delays count from the sign-up (started_at); two sends
// are at least MIN_HOURS_BETWEEN_SENDS apart. A disabled step is passed over without sending.
export function decideDripStep(steps: DripStep[], state: DripState, now: number = Date.now()): DripDecision {
  const next = steps.find((s) => s.step === state.current_step + 1)
  if (!next) return { kind: 'complete' }

  if (!next.enabled) return { kind: 'skip', step: next, reason: 'disabled' }

  const started = Date.parse(state.started_at)
  if (!Number.isFinite(started)) return { kind: 'wait', reason: 'not_due' }
  if (now - started < next.delay_hours * 3_600_000) return { kind: 'wait', reason: 'not_due' }

  if (state.last_sent_at) {
    const last = Date.parse(state.last_sent_at)
    if (Number.isFinite(last) && now - last < MIN_HOURS_BETWEEN_SENDS * 3_600_000) {
      return { kind: 'wait', reason: 'too_soon' }
    }
  }
  return { kind: 'due', step: next }
}
