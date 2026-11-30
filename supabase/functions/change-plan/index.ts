// Supabase Edge Function: switch plans during a trial (plan smooth-pondering-quill, Round C, 2026-11-30).
//
// Stripe's portal offers no plan switch on a trial with no card on file, so a trialing owner who
// picked the wrong plan was stuck. This swaps the subscription's plan price in place: same billing
// period, the trial end kept, no proration. stripe-webhook's customer.subscription.updated path then
// sets the org's tier from the new price, as it does for any plan change. Outside a trial, the
// upgrade page sends owners to the portal (which prorates).
//
// verify_jwt = true (config.toml); the caller must also be an owner/admin of the org, not "viewing as".

import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import Stripe from 'https://esm.sh/stripe@14.14.0?target=deno'
import { decidePlanChange, planChangeTarget, PLAN_CHANGE_MESSAGES, isMissingInStripe } from '../_shared/checkout-rules.ts'
import { CATALOG, PRICE_TO_TIER } from '../_shared/stripe-prices.ts'

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') as string, {
  apiVersion: '2023-10-16',
  httpClient: Stripe.createFetchHttpClient(),
})

const supabaseUrl = Deno.env.get('SUPABASE_URL')!
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const allowedOrigins = ['https://royaltyapp.ai', 'http://localhost:5173', 'http://localhost:5174', 'http://localhost:5175', 'http://localhost:5176']

function getCorsHeaders(req: Request) {
  const origin = req.headers.get('origin') || ''
  return {
    'Access-Control-Allow-Origin': allowedOrigins.includes(origin) ? origin : 'https://royaltyapp.ai',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  }
}

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req)
  const json = (body: unknown, status: number) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'No authorization header' }, 401)

    const supabase = createClient(supabaseUrl, supabaseServiceKey)
    const token = authHeader.replace('Bearer ', '')
    const { data: { user }, error: userError } = await supabase.auth.getUser(token)
    if (userError || !user) return json({ error: 'Invalid token' }, 401)

    // 10 plan switches an hour per user
    const { data: allowed } = await supabase.rpc('check_and_record_rate_limit', {
      p_identifier: user.id,
      p_action_type: 'change_plan',
      p_max_attempts: 10,
      p_window_minutes: 60,
    })
    if (allowed === false) return json({ error: 'Too many plan changes. Please wait an hour and try again.' }, 429)

    const { organizationId, tier } = await req.json().catch(() => ({}))
    if (typeof organizationId !== 'string' || !organizationId) return json({ error: 'organizationId is required' }, 400)

    const { data: org } = await supabase
      .from('organizations')
      .select('id, plan_type, subscription_status, stripe_subscription_id, stripe_customer_id')
      .eq('id', organizationId)
      .maybeSingle()
    if (!org) return json({ error: 'Organization not found' }, 404)

    const { data: membership } = await supabase
      .from('organization_members')
      .select('role, is_impersonating')
      .eq('organization_id', organizationId)
      .eq('user_id', user.id)
      .maybeSingle()

    const decision = decidePlanChange({ tier, org, membership })
    if (!decision.ok) {
      return json({ error: PLAN_CHANGE_MESSAGES[decision.code] || 'Plan change refused', code: decision.code }, decision.status)
    }

    let sub: Stripe.Subscription
    try {
      sub = await stripe.subscriptions.retrieve(org.stripe_subscription_id as string)
    } catch (err) {
      if (isMissingInStripe(err)) {
        return json({ error: PLAN_CHANGE_MESSAGES.no_subscription, code: 'no_subscription' }, 409)
      }
      throw err
    }
    // The org's subscription must be this customer's (never act on another customer's).
    if (org.stripe_customer_id && sub.customer !== org.stripe_customer_id) {
      return json({ error: PLAN_CHANGE_MESSAGES.no_subscription, code: 'no_subscription' }, 409)
    }

    const target = planChangeTarget(
      sub as unknown as Parameters<typeof planChangeTarget>[0],
      tier as string,
      CATALOG,
      PRICE_TO_TIER,
      Math.floor(Date.now() / 1000),
    )
    if (!target.ok) {
      return json({ error: PLAN_CHANGE_MESSAGES[target.code] || 'Plan change refused', code: target.code }, target.status)
    }

    const updated = await stripe.subscriptions.update(sub.id, {
      items: [{ id: target.itemId, price: target.toPrice }],
      proration_behavior: 'none',
      trial_end: target.trialEnd,
    })

    console.log(`Organization ${org.id}: trial plan ${target.fromPrice} -> ${target.toPrice} (${target.toKey})`)
    return json({ ok: true, tier, priceKey: target.toKey, trial_end: updated.trial_end, status: updated.status }, 200)
  } catch (error) {
    console.error('change-plan error:', (error as Error).message)
    return json({ error: 'Billing is unavailable right now. Please try again in a few minutes.', code: 'billing_unavailable' }, 500)
  }
})
