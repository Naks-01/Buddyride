import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')

test('new passenger profiles start unverified', async () => {
  const app = await read('../src/App.tsx')
  assert.match(app, /verification_status:\s*'not_started',\s*is_verified:\s*false/)
  assert.doesNotMatch(app, /verification_status:\s*'verified',\s*is_verified:\s*true/)
})

test('browser login never promotes an account role', async () => {
  const app = await read('../src/App.tsx')
  assert.doesNotMatch(app, /update\(\{\s*role:\s*'admin'/)
  assert.doesNotMatch(app, /update\(\{\s*role:\s*intendedRole/)
  assert.match(app, /Never change passenger\/driver/)
})

test('password recovery requires the Supabase recovery session and updates the password', async () => {
  const app = await read('../src/App.tsx')
  assert.match(app, /resetPasswordForEmail/)
  assert.match(app, /event === 'PASSWORD_RECOVERY' && session\?\.user/)
  assert.match(app, /auth\.updateUser\(\{ password \}\)/)
  assert.match(app, /Enter your account email first/)
})

test('the historical storage migration cannot drop user data', async () => {
  const sql = await read('../supabase/migrations/20261108000100_storage_and_admin_hardening.sql')
  assert.doesNotMatch(sql, /DROP\s+TABLE|TRUNCATE|DELETE\s+FROM\s+storage\.objects/i)
})

test('passenger My Trips loads the signed-in passenger ride history', async () => {
  const menu = await read('../src/components/PassengerNavigationMenu.tsx')
  assert.match(menu, /\.eq\('passenger_id',\s*profile\.id\)/)
  assert.match(menu, /case 'trips'/)
  assert.doesNotMatch(menu, /Your rides will appear here/)
})

test('driver online state depends on a successful dispatch status write', async () => {
  const driver = await read('../src/pages/DriverHome.tsx')
  assert.match(driver, /async function safeUpsertDriverStatus\(payload: any\): Promise<boolean>/)
  assert.match(driver, /if \(!statusSaved\) throw new Error\('Could not save your availability to the dispatch system/)
})

test('passengers and assigned drivers can cancel rides with role and cancellation metadata', async () => {
  const passenger = await read('../src/pages/PassengerHome.tsx')
  const driver = await read('../src/pages/DriverHome.tsx')
  const navigation = await read('../src/pages/DriverNavigationView.tsx')
  const schema = await read('../supabase/schema.sql')
  const migration = await read('../supabase/migrations/20261202000200_participant_ride_cancellation.sql')

  for (const [source, participantColumn] of [[driver, 'driver_id'], [navigation, 'driver_id']]) {
    assert.match(source, /\.update\(\{[\s\S]*status: 'cancelled',[\s\S]*cancelled_by: '(?:passenger|driver)'/)
    assert.match(source, /cancelled_at: (?:new Date\(\)\.toISOString\(\)|cancelledAt)/)
    assert.match(source, /cancelled_reason:/)
    assert.match(source, new RegExp(`\\.eq\\('${participantColumn}', user\\.id\\)`))
    assert.match(source, /\.select\('id,status,cancelled_by,cancelled_at,cancelled_reason,cancellation_fee'\)|\.select\(RIDE_SELECT_COLUMNS\)/)
    assert.match(source, /data\.status !== 'cancelled'/)
  }
  assert.match(passenger, /from\('rides'\)[\s\S]*update\(\{[\s\S]*status: 'cancelled',[\s\S]*cancelled_by: 'passenger',[\s\S]*cancelled_at: cancelledAt/)
  assert.match(passenger, /from\('ride_requests'\)[\s\S]*update\(\{[\s\S]*status: 'cancelled',[\s\S]*cancelled_by: 'passenger',[\s\S]*cancelled_at: cancelledAt/)
  assert.match(passenger, /data\.status !== 'cancelled'/)
  assert.match(schema, /rides_participant_cancel_update[\s\S]*auth\.uid\(\) = passenger_id or auth\.uid\(\) = driver_id[\s\S]*status = 'cancelled'/)
  assert.match(migration, /rides_participant_cancel_update[\s\S]*auth\.uid\(\) = passenger_id or auth\.uid\(\) = driver_id[\s\S]*status = 'cancelled'/)
  assert.match(schema, /old\.status = 'searching' and new\.status in \('accepted', 'cancelled'\)/)
  assert.match(schema, /old\.status = 'in_progress' and new\.status = 'completed'/)
})

test('strict lifecycle blocks cancelled rides from completion and permits participant ratings reads', async () => {
  const migration = await read('../supabase/migrations/20261203000200_strict_ride_cancellation.sql')
  const passenger = await read('../src/pages/PassengerHome.tsx')
  const driver = await read('../src/pages/DriverHome.tsx')
  const schema = await read('../supabase/schema.sql')

  assert.match(migration, /old\.status in \('searching', 'accepted', 'arrived'\)/)
  assert.doesNotMatch(migration, /old\.status = 'in_progress'[\s\S]{0,80}new\.status = 'cancelled'/)
  assert.match(migration, /raise exception 'Cannot complete cancelled ride'/)
  assert.match(migration, /status = 'completed'[\s\S]*where id = p_ride_id[\s\S]*status = 'in_progress'/)
  assert.match(migration, /create policy ratings_participant_select on public\.ratings/)
  assert.match(schema, /ratings_participant_select" on public\.ratings/)
  assert.match(passenger, /if \(newStatus === 'cancelled'\)[\s\S]*handleRideCancelled/)
  assert.match(passenger, /finishedRide\.status !== 'completed' \|\| cancelledRideIdRef\.current === finishedRide\.id/)
  assert.match(driver, /if \(updatedRide\.status === 'completed'\)[\s\S]*else if \(updatedRide\.status === 'cancelled'\)/)
  assert.match(driver, /!?\[['"]completed['"], ['"]rated['"]\]\.includes\(ratingRide\.status\)/)
})

test('driver rating flow closes pending rides and recovers stale R2 test rides', async () => {
  const driver = await read('../src/pages/DriverHome.tsx')
  const closureMigration = await read('../supabase/migrations/20261203000400_allow_driver_ride_closure.sql')

  assert.match(driver, /\.update\(\{ status: 'closed', rated: true \}\)/)
  assert.match(driver, /\.eq\('fare', 2\)[\s\S]*\.in\('status', \['completed', 'rated'\]\)[\s\S]*\.lt\('created_at', staleTestRideCutoff\)/)
  assert.match(driver, /\.in\('status', \['completed', 'rated'\]\)[\s\S]*\.eq\('rated', false\)/)
  assert.match(driver, /get_ride_passenger_identity/)
  assert.doesNotMatch(driver, /ratingRide \? 'RATE PASSENGER'/)
  assert.match(closureMigration, /actor_id = old\.driver_id and new\.rated is true/)
})

test('passenger dispatch uses the request channel and safe cancellation updates', async () => {
  const passenger = await read('../src/pages/PassengerHome.tsx')
  const driver = await read('../src/pages/DriverHome.tsx')
  const schema = await read('../supabase/schema.sql')
  const migration = await read('../supabase/migrations/20261203000500_create_ride_ratings.sql')

  assert.match(passenger, /passenger_id: effectiveId,[\s\S]*pickup_lat: pCoords\[1\],[\s\S]*pickup_lng: pCoords\[0\],[\s\S]*dropoff_address:[\s\S]*status: 'searching'/)
  assert.match(passenger, /table: 'rides', filter: 'id=eq\.' \+ ride\.id/)
  assert.match(passenger, /from\('rides'\)[\s\S]*update\(\{[\s\S]*cancelled_by: 'passenger'/)
  assert.match(passenger, /from\('ride_requests'\)[\s\S]*update\(\{[\s\S]*cancelled_by: 'passenger'/)
  assert.doesNotMatch(passenger, /rpc\('cancel_ride'/)
  assert.match(passenger, /receiptRide\.fare/)
  assert.match(driver, /table: 'ride_requests'/)
  assert.match(schema, /perform public\.dispatch_ride_to_driver\(new\.id\)/)
  assert.match(migration, /alter publication supabase_realtime add table public\.ride_requests/)
  assert.match(migration, /search_radius_km double precision not null default 2/)
  assert.match(migration, /create table if not exists public\.ride_ratings/)
  assert.doesNotMatch(migration, /Anyone can (?:insert|read) ratings/)
})

test('driver home bundle balance only selects deployed active unexpired bundle fields', async () => {
  const hook = await read('../src/hooks/useBundle.ts')
  assert.match(hook, /\.select\('id,trips_remaining,expires_at,status,created_at'\)/)
  assert.match(hook, /\.eq\('status', 'active'\)/)
  assert.match(hook, /\.gt\('trips_remaining', 0\)/)
  assert.match(hook, /\.gt\('expires_at', now\)/)
  assert.doesNotMatch(hook, /bundle_type/)
})

test('payment verification only activates the authenticated driver purchase', async () => {
  const verify = await read('../supabase/functions/verify-bundle-payment/index.ts')
  const migration = await read('../supabase/migrations/20261201000300_upgrade_legacy_bundle_payments.sql')
  assert.match(verify, /p\.driver_id!==user\.id/)
  assert.match(migration, /purchase\.driver_id, purchase\.id,[\s\S]*purchase\.trips, purchase\.trips/)
  assert.match(migration, /make_interval\(days => purchase\.valid_days\)/)
  assert.match(migration, /purchase\.paystack_reference, expiry, expiry/)
})

test('bundle-model finance does not pretend to execute driver bank payouts', async () => {
  const finance = await read('../src/pages/AdminFinance.tsx')
  assert.match(finance, /Bundle Sales/)
  assert.match(finance, /Driver keeps 100% of fare/)
  assert.doesNotMatch(finance, /Mark Paid|currently filtered unpaid trips/)
})

test('driver earnings pay 100 percent of the fare and do not offer Google Maps', async () => {
  const menu = await read('../src/components/NavigationMenu.tsx')
  assert.match(menu, /Number\(ride\.fare \|\| 0\)/)
  assert.match(menu, /100% of each fare/)
  assert.doesNotMatch(menu, /commission_percent|commissionPercent|Google Maps/)
})

test('bundle purchases cannot create credits from the browser or simulated success', async () => {
  const page = await read('../src/pages/DriverBundlePurchase.tsx')
  assert.match(page, /start-bundle-checkout/)
  assert.match(page, /verify-bundle-payment/)
  assert.doesNotMatch(page, /simulate success|sim_\$\{|driver_bundles.*insert/)
})

test('trip acceptance is enforced by the server-side bundle RPC', async () => {
  const driver = await read('../src/pages/DriverHome.tsx')
  const sql = await read('../supabase/migrations/20261124000200_bundle_model_paystack.sql')
  assert.match(driver, /accept_ride_with_bundle/)
  assert.match(sql, /create or replace function public\.accept_ride_with_bundle/)
  assert.match(sql, /active bundle with enough credits/)
})

test('browser configuration contains no payment or service-role secrets', async () => {
  const env = await read('../.env.example')
  const payments = await read('../supabase/functions/_shared/bundle-payments.ts')
  assert.doesNotMatch(env, /VITE_[A-Z0-9_]*(?:PAYSTACK|SERVICE_ROLE)/i)
  assert.match(payments, /Deno\.env\.get\('PAYSTACK_SECRET_KEY'\)/)
  assert.match(payments, /Deno\.env\.get\('SUPABASE_SERVICE_ROLE_KEY'\)/)
})

test('bundle catalog and 100km credit rule are locked to the exact approved model', async () => {
  const migration = await read('../supabase/migrations/20261205000200_lock_exact_bundle_catalog.sql')
  const checkout = await read('../supabase/functions/start-bundle-checkout/index.ts')
  const lifecycle = await read('../supabase/migrations/20261203000100_bolt_ride_lifecycle.sql')
  const admin = await read('../src/pages/AdminSettings.tsx')
  const passenger = await read('../src/pages/PassengerHome.tsx')
  assert.match(migration, /\('buddy_lite', 5, 25, 30, true\)/)
  assert.match(migration, /\('buddy_lite', 8, 35, 30, true\)/)
  assert.match(migration, /\('buddy_lite', 12, 50, 30, true\)/)
  assert.match(migration, /\('buddy_plus', 5, 30, 30, true\)/)
  assert.match(migration, /\('buddy_plus', 8, 45, 30, true\)/)
  assert.match(migration, /\('buddy_plus', 12, 65, 30, true\)/)
  assert.match(migration, /\('buddy_plus', 35, 130, 30, true\)/)
  assert.match(migration, /\('buddy_max', 5, 40, 30, true\)/)
  assert.match(migration, /\('buddy_max', 8, 60, 30, true\)/)
  assert.match(migration, /\('buddy_max', 35, 180, 30, true\)/)
  assert.match(migration, /bundle_prices_lock_exact_catalog/)
  assert.match(checkout, /validDays !== 30/)
  assert.match(checkout, /locked BuddyRide catalog/)
  assert.match(lifecycle, /distance_km, 0\) >= 100/)
  assert.match(admin, /Locked 30-Day Bundle Prices/)
  assert.doesNotMatch(admin, /updateBundle/)
  assert.match(passenger, /setSelectedPaymentMethod/)
  assert.match(passenger, /💵 Cash/)
  assert.match(passenger, /💳 Card/)
  assert.match(migration, /new\.payment_method not in \('cash', 'card'\)/)
})

test('OTP SMS uses only the configured SMSMessenger provider', async () => {
  const send = await read('../supabase/functions/send-sms-otp/index.ts')
  const env = await read('../.env.example')
  const docs = [
    await read('../README.md'),
    await read('../DEPLOYMENT_STEPS.md'),
    await read('../LAUNCH_REPORT.md'),
    await read('../launch-checklist.json'),
  ].join('\n')
  assert.match(send, /sms1\.smsmessenger\.co\.za\/app\/api\/rest\/v1\/sms\/send\.json/)
  assert.match(send, /SMSMESSENGER_USERNAME/)
  assert.match(send, /SMSMESSENGER_API_KEY/)
  assert.match(send, /recipientNumber: phone\.replace\('\+', ''\)/)
  assert.match(send, /Your BuddyRide code is \$\{newCode\}\. Do not share it\./)
  assert.match(send, /attempts/)
  assert.match(env, /SMSMESSENGER_USERNAME/)
  assert.match(env, /SMSMESSENGER_API_KEY/)
})

test('driver online eligibility is enforced by the database', async () => {
  const migration = await read('../supabase/migrations/20261201000100_online_bundle_eligibility.sql')
  assert.match(migration, /verification_status <> 'approved'/)
  assert.match(migration, /available_credits <= 0/)
  assert.match(migration, /Only an admin can change a profile role/)
})

test('maps do not initialize at zero coordinates or default to a city', async () => {
  const passengerMap = await read('../src/components/PassengerTomTomMap.tsx')
  const driverMap = await read('../src/components/DriverMapboxMap.tsx')
  const bundles = await read('../supabase/migrations/20261201000200_supabase_bundle_price_contract.sql')
  // FIXED: Driver is now Mapbox, not MapLibre/TomTom. No [0,0], no maplibre, uses Mapbox token.
  assert.doesNotMatch(passengerMap, /:\s*\[0,\s*0\]/)
  assert.doesNotMatch(driverMap, /:\s*\[0,\s*0\]/)
  assert.doesNotMatch(driverMap, /maplibre-gl/)
  assert.doesNotMatch(driverMap, /workerClass/)
  assert.match(driverMap, /mapbox-gl/)
  assert.match(driverMap, /VITE_MAPBOX_ACCESS_TOKEN/)
  assert.match(driverMap, /mapboxgl\.accessToken = token/)
  assert.match(driverMap, /isValidLocation\(driverLocation\)/)
  assert.match(driverMap, /isValidLocation\(center\)/)
  assert.match(passengerMap, /if \(!safeCenter\)/)
  assert.doesNotMatch(bundles, /price\s+between\s+10\s+and\s+50/i)
})

test('bundle checkout and activation use Supabase price and validity', async () => {
  const page = await read('../src/pages/DriverBundlePurchase.tsx')
  const checkout = await read('../supabase/functions/start-bundle-checkout/index.ts')
  const paymentVerification = await read('../supabase/functions/_shared/bundle-payments.ts')
  const migration = await read('../supabase/migrations/20261201000200_supabase_bundle_price_contract.sql')
  assert.match(page, /\.from\('bundle_prices'\)[\s\S]*?\.select\('\*'\)[\s\S]*?\.eq\('is_active', true\)[\s\S]*?\.order\('trips'\)/)
  assert.match(page, /Buddy Lite \(2 seats\)/)
  assert.match(page, /Buddy \(4 seats\) - POPULAR/)
  assert.match(page, /Buddy XL \(7 seats\)/)
  assert.match(page, /\{bundle\.trips\} trips • \{bundle\.validDays\} days • R\{bundle\.price\}/)
  assert.match(page, /PaystackLogo/)
  assert.match(page, /Pay with Paystack \/ Card/)
  assert.match(checkout, /\.eq\('is_active', true\)/)
  assert.match(checkout, /bundleQuery = bundleQuery\.eq\('id', bundleId\)/)
  assert.match(checkout, /bundleQuery = bundleQuery\.eq\('category', category\)/)
  assert.match(checkout, /bundleQuery = bundleQuery\.eq\('trips', requestedTrips\)/)
  assert.match(checkout, /bundle_price_id: String\(bundle\.id\)/)
  assert.doesNotMatch(checkout, /body\.price|body\.bundle_price_id/)
  assert.match(checkout, /body\.category \?\? body\.bundle_id/)
  assert.match(checkout, /seatCategories/)
  assert.match(checkout, /nameCategories/)
  assert.doesNotMatch(checkout, /body\.amount|body\.email/)
  assert.match(checkout, /received_fields: receivedFields/)
  assert.match(checkout, /console\.error\('\[start-bundle-checkout\]/)
  assert.match(checkout, /const reference = `BR_\$\{user\.id\}_\$\{Date\.now\(\)\}`/)
  assert.match(checkout, /amount:\s*Math\.round\(price \* 100\)/)
  assert.match(checkout, /email:\s*user\.email/)
  assert.match(checkout, /valid_days:\s*validDays/)
  assert.match(paymentVerification, /api\.paystack\.co\/transaction\/verify/)
  assert.match(paymentVerification, /d\?\.status!=='success'/)
  assert.match(migration, /expiry := now\(\) \+ make_interval\(days => purchase\.valid_days\)/)
  assert.match(migration, /trips_remaining, price, amount_paid/)
  assert.match(migration, /bundle_category,[\s\S]*bundle_expires_at/)
  assert.doesNotMatch(migration, /create unique index if not exists bundle_prices_category_uidx/i)
  const compatibilityMigration = await read('../supabase/migrations/20261201000300_upgrade_legacy_bundle_payments.sql')
  assert.match(compatibilityMigration, /bundle_price_id text/)
  assert.match(compatibilityMigration, /create policy bundle_purchases_driver_read/)
  assert.match(compatibilityMigration, /add column if not exists bundle_category text/)
  assert.match(compatibilityMigration, /add column if not exists bundle_expires_at timestamptz/)
  assert.match(compatibilityMigration, /purchase\.valid_days/)
})

test('valid GPS accuracy never gates map initialization or map rendering', async () => {
  const passengerMap = await read('../src/components/PassengerTomTomMap.tsx')
  const driverMap = await read('../src/components/DriverMapboxMap.tsx')
  const locationHook = await read('../src/hooks/useDriverLocation.ts')
  for (const map of [passengerMap, driverMap]) {
    assert.doesNotMatch(map, /isWebGLAvailable/)
    assert.doesNotMatch(map, /if \(mapFailed\)\s*\{\s*return/)
    assert.match(map, /GPS accuracy ±/)
  }
  // FIXED: Passenger still uses safeCenter, Driver Mapbox uses start/initial + jumpTo with lngLat
  assert.match(passengerMap, /map\.jumpTo\(\{ center: \[safeCenter\[0\], safeCenter\[1\]\]/)
  assert.match(driverMap, /map\.jumpTo\(\{ center: lngLat/)
  assert.match(driverMap, /mapboxgl\.Map\(\{/)
  assert.match(locationHook, /setLocation\(pos\)/)
  assert.match(locationHook, /map is active; waiting for a more precise fix/i)
})

test('PWA shell has an offline fallback and a manifest', async () => {
  const html = await read('../index.html')
  const worker = await read('../public/sw.js')
  const manifest = await read('../public/manifest.json')
  assert.match(html, /rel="manifest" href="\/manifest\.json"/)
  assert.match(worker, /caches\.match\(SHELL_URL\)/)
  assert.match(worker, /BuddyRide is offline/)
  assert.match(manifest, /"display": "standalone"/)
})

test('passenger pickup and fares never use fabricated fallback data', async () => {
  const passenger = await read('../src/pages/PassengerHome.tsx')
  const fareFunction = await read('../supabase/functions/calculate-fare/index.ts')
  const schema = await read('../supabase/schema.sql')
  const migration = await read('../supabase/migrations/20261205000100_remove_unrated_profile_defaults.sql')

  assert.match(passenger, /useState<\[number, number\] \| null>\(null\)/)
  assert.doesNotMatch(passenger, /setPickup\('Polokwane Central'\)|setPickup\('My Location - Polokwane'\)/)
  assert.doesNotMatch(passenger, /setPaymentMethod\('card'\)|Card - pay in app after trip/)
  assert.match(passenger, /Number\(quote\.total_fare\) <= 0/)
  assert.match(fareFunction, /calculateRoute/)
  assert.match(fareFunction, /passenger_id: user\.id/)
  assert.match(fareFunction, /if \(quoteError\) throw quoteError/)
  assert.doesNotMatch(fareFunction, /straight \* 1\.35|if \(!Number\.isFinite\(km\)\) km = 5/)
  assert.match(schema, /new\.rating := null;/)
  assert.match(migration, /alter column rating drop default/)
  assert.match(migration, /set rating = null/)
})

test('service-area, profile-city, and saved-place location data have no fabricated fallback', async () => {
  const [passenger, onboarding, driver, zones, profile, savedPlaces, fareFunction, tomtom, map, adminMap] = await Promise.all([
    read('../src/pages/PassengerHome.tsx'),
    read('../src/pages/DriverOnboarding.tsx'),
    read('../src/pages/DriverHome.tsx'),
    read('../src/pages/AdminZones.tsx'),
    read('../src/pages/PassengerProfile.tsx'),
    read('../src/lib/savedPlaces.ts'),
    read('../supabase/functions/calculate-fare/index.ts'),
    read('../src/lib/tomtom.ts'),
    read('../src/components/PassengerTomTomMap.tsx'),
    read('../src/pages/AdminDashboard.tsx'),
  ])
  assert.doesNotMatch(passenger, /FALLBACK_ZONES|POLOKWANE_CENTER|lat=-23\.9045|lon=29\.4589/)
  assert.match(passenger, /service_zones.*eq\('is_active', true\)/)
  assert.doesNotMatch(onboarding, /FALLBACK_ZONES/)
  assert.doesNotMatch(driver, /\?\s*\[\{id:'polokwane'/)
  assert.doesNotMatch(zones, /DEFAULT_ZONES|-23\.9045/)
  assert.doesNotMatch(profile, /city:\s*'Polokwane'|\|\|\s*'Polokwane'/)
  assert.doesNotMatch(savedPlaces, /return \[29\.4589,\s*-23\.9045\]/)
  assert.match(savedPlaces, /invalid coordinates/)
  assert.match(fareFunction, /service_zones/)
  assert.match(fareFunction, /Pickup and destination must be inside active service areas/)
  assert.doesNotMatch(tomtom, /photon\.komoot|lat=-23\.9045|lon=29\.4589/)
  assert.doesNotMatch(map, /tile\.openstreetmap\.org/)
  assert.match(map, /TomTom map key is not configured/)
  assert.doesNotMatch(adminMap, /POLOKWANE_CENTER|Center: Polokwane/)
})