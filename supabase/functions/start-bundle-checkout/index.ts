import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { admin, anon, url, secret, response, originAllowed } from '../_shared/bundle-payments.ts'

const CATEGORIES = ['buddy_lite', 'buddy_plus', 'buddy_max'] as const

Deno.serve(async req => {
  const origin = originAllowed(req)
  if (req.method === 'OPTIONS') return response({}, 200, origin || 'null')
  if (!origin) return response({ error: 'Origin not allowed' }, 403)
  if (req.method !== 'POST') return response({ error: 'Method not allowed' }, 405, origin)

  try {
    if (!secret) throw new Error('PAYSTACK_SECRET_KEY is not configured')
    const authorization = req.headers.get('Authorization')
    if (!authorization) return response({ error: 'Authentication required' }, 401, origin)

    const client = createClient(url, anon, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: { user }, error: authError } = await client.auth.getUser()
    if (authError || !user?.email) return response({ error: 'Signed-in account with email required' }, 401, origin)

    const body = await req.json()
    const category = body?.category
    if (typeof category !== 'string' || !CATEGORIES.includes(category as typeof CATEGORIES[number])) {
      return response({ error: 'Invalid category' }, 400, origin)
    }

    const { data: profile, error: profileError } = await admin
      .from('profiles')
      .select('role,is_verified,verification_status,is_banned')
      .eq('id', user.id)
      .single()
    if (profileError || !profile) throw profileError || new Error('Driver profile not found')
    if (profile.role !== 'driver' || profile.is_banned || profile.is_verified !== true || !['approved', 'verified'].includes(profile.verification_status)) {
      return response({ error: 'Approved driver KYC is required' }, 403, origin)
    }

    const { data: bundle, error: bundleError } = await admin
      .from('bundle_prices')
      .select('category,trips,price,valid_days,is_active')
      .eq('category', category)
      .eq('is_active', true)
      .maybeSingle()
    if (bundleError) throw bundleError
    if (!bundle) return response({ error: 'Bundle unavailable' }, 404, origin)

    const trips = Number(bundle.trips)
    const price = Number(bundle.price)
    const validDays = Number(bundle.valid_days)
    if (!Number.isInteger(trips) || trips <= 0 || !Number.isFinite(price) || price <= 0 || !Number.isInteger(validDays) || validDays <= 0) {
      throw new Error('Bundle configuration is invalid')
    }

    const baseUrl = Deno.env.get('APP_BASE_URL')
    if (!baseUrl) throw new Error('APP_BASE_URL is not configured')
    const callback = new URL('/driver/bundle', baseUrl)
    const reference = `BR_${user.id}_${Date.now()}`
    callback.searchParams.set('bundle_payment', 'verify')
    callback.searchParams.set('reference', reference)

    const { data: purchase, error: purchaseError } = await admin
      .from('bundle_purchases')
      .insert({
        driver_id: user.id,
        bundle_price_id: category,
        category,
        bundle_name: category,
        trips,
        valid_days: validDays,
        amount: price,
        price,
        paystack_reference: reference,
        status: 'pending',
      })
      .select('id')
      .single()
    if (purchaseError) throw purchaseError

    const paystackResponse = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: user.email,
        amount: Math.round(price * 100),
        currency: 'ZAR',
        reference,
        callback_url: callback.toString(),
        metadata: { purchase_id: purchase.id, driver_id: user.id, bundle_price_id: category, category },
      }),
    })
    const payload = await paystackResponse.json()
    if (!paystackResponse.ok || !payload.status || !payload.data?.authorization_url) {
      const { error: updateError } = await admin.from('bundle_purchases').update({ status: 'failed' }).eq('id', purchase.id)
      if (updateError) throw updateError
      throw new Error(payload.message || 'Paystack initialization failed')
    }

    return response({ authorization_url: payload.data.authorization_url, reference }, 200, origin)
  } catch (error) {
    return response({ error: error instanceof Error ? error.message : 'Checkout failed' }, 400, origin)
  }
})
