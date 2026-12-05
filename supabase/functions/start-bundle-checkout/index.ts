import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { admin, anon, url, secret, response, originAllowed } from '../_shared/bundle-payments.ts'

const CATEGORIES = ['buddy_lite', 'buddy_plus', 'buddy_max'] as const
type BundleCategory = typeof CATEGORIES[number]

const EXACT_BUNDLES: Record<BundleCategory, Record<number, number>> = {
  buddy_lite: { 5: 25, 8: 35, 12: 50 },
  buddy_plus: { 5: 30, 8: 45, 12: 65, 35: 130 },
  buddy_max: { 5: 40, 8: 60, 35: 180 },
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resolveCategory(body: Record<string, unknown>): BundleCategory | null {
  const requestedCategory = body.category ?? body.bundle_id
  if (typeof requestedCategory === 'string' && CATEGORIES.includes(requestedCategory as BundleCategory)) {
    return requestedCategory as BundleCategory
  }

  const seatCategories: Record<number, BundleCategory> = {
    2: 'buddy_lite',
    4: 'buddy_plus',
    7: 'buddy_max',
  }
  const seats = Number(body.seats)
  if (Number.isInteger(seats) && seatCategories[seats]) return seatCategories[seats]

  if (typeof body.bundle_name === 'string') {
    const name = body.bundle_name.trim().toLowerCase()
    const nameCategories: Record<string, BundleCategory> = {
      'buddy lite': 'buddy_lite',
      'buddy lite (2 seats)': 'buddy_lite',
      'buddy': 'buddy_plus',
      'buddy plus': 'buddy_plus',
      'buddy (4 seats)': 'buddy_plus',
      'buddy xl': 'buddy_max',
      'buddy max': 'buddy_max',
      'buddy xl (7 seats)': 'buddy_max',
    }
    if (nameCategories[name]) return nameCategories[name]
  }

  return null
}

Deno.serve(async req => {
  const origin = originAllowed(req)
  const receivedFields: string[] = []
  let category: BundleCategory | null = null

  const fail = (reason: string, status: number) => {
    console.error('[start-bundle-checkout]', reason, { status, receivedFields, category })
    return response({ error: reason, received_fields: receivedFields }, status, origin || 'null')
  }

  if (req.method === 'OPTIONS') return response({}, 200, origin || 'null')
  if (!origin) return fail('Origin not allowed', 403)
  if (req.method !== 'POST') return fail('Method not allowed', 405)
  if (!secret) return fail('PAYSTACK_SECRET_KEY is not configured', 500)

  const authorization = req.headers.get('Authorization')
  if (!authorization) return fail('Authentication required', 401)

  const client = createClient(url, anon, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data: { user }, error: authError } = await client.auth.getUser()
  if (authError || !user) return fail('Signed-in account required', 401)
  if (!user.email) return fail('Add an email address to your account before purchasing a bundle', 400)

  let body: unknown
  try {
    body = JSON.parse(await req.clone().text())
  } catch {
    return fail('Request body must be valid JSON', 400)
  }
  if (!isRecord(body)) return fail('Request body must be a JSON object', 400)

  receivedFields.push(...Object.keys(body))
  const rawBundleId = body.bundle_id
  const parsedBundleId = typeof rawBundleId === 'number'
    ? rawBundleId
    : typeof rawBundleId === 'string' && /^\d+$/.test(rawBundleId)
      ? Number(rawBundleId)
      : null
  const bundleId = Number.isSafeInteger(parsedBundleId) && Number(parsedBundleId) > 0 ? Number(parsedBundleId) : null
  category = resolveCategory(body)
  if (!category && bundleId === null) return fail('Provide a valid bundle_id, category, bundle_name, or seats value', 400)

  try {
    const { data: profile, error: profileError } = await admin
      .from('profiles')
      .select('role,is_verified,verification_status,is_banned')
      .eq('id', user.id)
      .maybeSingle()
    if (profileError) {
      console.error('[start-bundle-checkout] profile lookup failed', profileError.message)
      return fail('Could not verify driver profile', 500)
    }
    if (!profile) return fail('Driver profile not found', 403)
    if (profile.role !== 'driver' || profile.is_banned || profile.is_verified !== true || !['approved', 'verified'].includes(profile.verification_status)) {
      return fail('Approved driver KYC is required', 403)
    }

    let bundleQuery = admin
      .from('bundle_prices')
      .select('id,category,trips,price,valid_days,is_active')
      .eq('is_active', true)
    if (bundleId !== null) {
      bundleQuery = bundleQuery.eq('id', bundleId)
    } else {
      bundleQuery = bundleQuery.eq('category', category)
      if (body.trips !== undefined) {
        const requestedTrips = Number(body.trips)
        if (!Number.isInteger(requestedTrips) || requestedTrips <= 0) {
          return fail('trips must be a positive whole number', 400)
        }
        bundleQuery = bundleQuery.eq('trips', requestedTrips)
      }
    }
    const { data: bundles, error: bundleError } = await bundleQuery.limit(2)
    if (bundleError) {
      console.error('[start-bundle-checkout] active bundle lookup failed', bundleError.message)
      return fail('Could not load active bundle price from Supabase', 500)
    }
    if (!bundles?.length) return fail('No active bundle found for the selected bundle', 404)
    if (bundles.length > 1) return fail('Multiple bundle tiers match; submit the selected bundle_id or trips value', 400)
    const bundle = bundles[0]
    if (!CATEGORIES.includes(bundle.category as BundleCategory)) return fail('Selected bundle has an invalid category', 500)
    if (category && category !== bundle.category) return fail('bundle_id and category do not match', 400)

    const trips = Number(bundle.trips)
    const price = Number(bundle.price)
    const validDays = Number(bundle.valid_days)
    if (!Number.isInteger(trips) || trips <= 0 || !Number.isFinite(price) || price <= 0 || !Number.isInteger(validDays) || validDays <= 0) {
      return fail('Active bundle has invalid trips, price, or valid_days in Supabase', 500)
    }
    if (validDays !== 30) return fail('Only 30-day bundle periods are allowed', 500)
    const exactPrice = EXACT_BUNDLES[bundle.category as BundleCategory]?.[trips]
    if (exactPrice === undefined || price !== exactPrice) {
      return fail('Selected bundle does not match the locked BuddyRide catalog', 500)
    }
    if (body.trips !== undefined && Number(body.trips) !== trips) return fail('Selected bundle_id and trips do not match', 400)
    category = bundle.category as BundleCategory

    const baseUrl = Deno.env.get('APP_BASE_URL')
    if (!baseUrl) return fail('APP_BASE_URL is not configured', 500)
    let callback: URL
    try {
      callback = new URL('/driver/bundle', baseUrl)
    } catch {
      return fail('APP_BASE_URL is invalid', 500)
    }

    const reference = `BR_${user.id}_${Date.now()}`
    callback.searchParams.set('bundle_payment', 'verify')
    callback.searchParams.set('reference', reference)

    const { data: purchase, error: purchaseError } = await admin
      .from('bundle_purchases')
      .insert({
        driver_id: user.id,
        bundle_price_id: String(bundle.id),
        category,
        bundle_name: `${category} - ${trips} trips`,
        trips,
        valid_days: validDays,
        amount: price,
        price,
        paystack_reference: reference,
        status: 'pending',
      })
      .select('id')
      .single()
    if (purchaseError) {
      console.error('[start-bundle-checkout] purchase insert failed', purchaseError.message)
      return fail('Could not create pending bundle purchase', 500)
    }

    let payload: Record<string, unknown>
    let paystackResponse: Response
    try {
      paystackResponse = await fetch('https://api.paystack.co/transaction/initialize', {
        method: 'POST',
        headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: user.email,
          amount: Math.round(price * 100),
          currency: 'ZAR',
          reference,
          callback_url: callback.toString(),
          metadata: { purchase_id: purchase.id, driver_id: user.id, bundle_price_id: String(bundle.id), category },
        }),
      })
      const parsedPayload: unknown = await paystackResponse.json()
      if (!isRecord(parsedPayload)) throw new Error('Paystack returned an invalid response')
      payload = parsedPayload
    } catch (error) {
      const { error: updateError } = await admin.from('bundle_purchases').update({ status: 'failed' }).eq('id', purchase.id)
      console.error('[start-bundle-checkout] Paystack initialization request failed', error, updateError?.message)
      return fail('Could not connect to Paystack to initialize checkout', 502)
    }

    const paystackData = isRecord(payload.data) ? payload.data : {}
    const authorizationUrl = typeof paystackData.authorization_url === 'string' ? paystackData.authorization_url : null
    const paystackMessage = typeof payload.message === 'string' ? payload.message : null
    if (!paystackResponse.ok || payload.status !== true || !authorizationUrl) {
      const { error: updateError } = await admin.from('bundle_purchases').update({ status: 'failed' }).eq('id', purchase.id)
      console.error('[start-bundle-checkout] Paystack rejected checkout', {
        status: paystackResponse.status,
        reason: paystackMessage || 'authorization_url missing',
        updateError: updateError?.message,
      })
      return fail(paystackMessage || 'Paystack did not return an authorization URL', 502)
    }

    return response({ authorization_url: authorizationUrl, reference }, 200, origin)
  } catch (error) {
    console.error('[start-bundle-checkout] unexpected failure', error)
    return fail('Unexpected checkout error', 500)
  }
})
