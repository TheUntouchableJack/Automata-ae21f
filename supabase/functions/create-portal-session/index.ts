// Supabase Edge Function: Create Stripe Customer Portal Session
// SECURE: Allows customers to manage their subscription securely

import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import Stripe from 'https://esm.sh/stripe@14.14.0?target=deno'
import { isMissingInStripe, safeReturnUrl } from '../_shared/checkout-rules.ts'

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') as string, {
  apiVersion: '2023-10-16',
  httpClient: Stripe.createFetchHttpClient(),
})

const supabaseUrl = Deno.env.get('SUPABASE_URL')!
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

// Allow production and local development origins
const allowedOrigins = ['https://royaltyapp.ai', 'http://localhost:5173', 'http://localhost:5174', 'http://localhost:5175', 'http://localhost:5176'];

function getCorsHeaders(req: Request) {
  const origin = req.headers.get('origin') || '';
  return {
    'Access-Control-Allow-Origin': allowedOrigins.includes(origin) ? origin : 'https://royaltyapp.ai',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  };
}

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);

  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    // Get authorization header
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: 'No authorization header' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Verify user with Supabase
    const supabase = createClient(supabaseUrl, supabaseServiceKey)
    const token = authHeader.replace('Bearer ', '')
    const { data: { user }, error: userError } = await supabase.auth.getUser(token)

    if (userError || !user) {
      return new Response(
        JSON.stringify({ error: 'Invalid token' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Parse request body
    const { organizationId, returnUrl } = await req.json()

    // Get organization
    const { data: org, error: orgError } = await supabase
      .from('organizations')
      .select('id, stripe_customer_id')
      .eq('id', organizationId)
      .single()

    if (orgError || !org) {
      return new Response(
        JSON.stringify({ error: 'Organization not found' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Verify user has access
    const { data: membership } = await supabase
      .from('organization_members')
      .select('role')
      .eq('organization_id', organizationId)
      .eq('user_id', user.id)
      .single()

    // The role was already being selected and then discarded, so ANY org
    // member could open the organization's Stripe billing portal — invoices,
    // payment methods, the lot. Same guard as cancel-subscription/index.ts.
    if (!membership || !['owner', 'admin'].includes(membership.role)) {
      return new Response(
        JSON.stringify({ error: 'Access denied. Only owners and admins can manage subscriptions.' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Check if organization has a Stripe customer
    if (!org.stripe_customer_id) {
      return new Response(
        JSON.stringify({ error: 'No billing account found. Please subscribe first.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // Return only to our own pages
    const requestOrigin = req.headers.get('origin') || ''
    const origin = allowedOrigins.includes(requestOrigin) ? requestOrigin : 'https://royaltyapp.ai'

    // Create portal session. A customer from the old Stripe account (Language App AI, before
    // 2026-11-26) isn't in Royalty's account: that org has no billing here yet.
    let session
    try {
      session = await stripe.billingPortal.sessions.create({
        customer: org.stripe_customer_id,
        return_url: safeReturnUrl(returnUrl, allowedOrigins, `${origin}/app/settings.html`),
      })
    } catch (err) {
      if (!isMissingInStripe(err)) throw err
      console.log(`Organization ${organizationId}: customer ${org.stripe_customer_id} is not in this Stripe account`)
      return new Response(
        JSON.stringify({ error: 'No billing account yet. Choose a plan first.', code: 'no_billing_account' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    return new Response(
      JSON.stringify({ url: session.url }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )

  } catch (error) {
    // Details stay in the function log; Stripe's own text can name the (masked) secret key.
    console.error('Error creating portal session:', error)
    return new Response(
      JSON.stringify({ error: 'Billing is unavailable right now. Please try again in a few minutes.', code: 'billing_unavailable' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})
