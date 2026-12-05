# BuddyRide1 bundle-only model change — 24 November 2026

## Commercial rules implemented
- Drivers receive 100% of each trip fare. New trip completion records `driver_earnings = total_fare` and `buddyride_commission = 0`.
- Paystack is used only for driver bundle purchases. Passenger trips offer direct cash or card payment to the driver and reject unsupported payment methods in the database.
- A driver must be KYC-approved, online, not banned, not already on another active trip, and have enough unexpired credits for the requested ride category before the server accepts the ride.
- Credits are consumed once, in the database `complete_ride` transaction. Trips under 100 km use one credit; trips of 100 km or longer use two.
- A bundle purchase is pending until Paystack confirms it through server-side transaction verification or the signed webhook. Only the service-role activation RPC creates driver credits. Browser code cannot mint credits.
- The 30-day BuddyRide bundle catalog is locked to the published exact tiers and prices. Admin UI cannot edit it.

Locked catalog:
- Buddy Lite: 5 trips R25, 8 trips R35, 12 trips R50.
- Buddy: 5 trips R30, 8 trips R45, 12 trips R65, 35 trips R130.
- Buddy XL: 5 trips R40, 8 trips R60, 35 trips R180.
- A trip under 100 km consumes 1 credit. A trip of exactly 100 km or longer consumes 2 credits.

## Changed code
- `src/pages/DriverBundlePurchase.tsx`: removed fake/simulated purchase and hard-coded fallback packs; uses `start-bundle-checkout` and `verify-bundle-payment`.
- `src/pages/DriverHome.tsx`: acceptance now calls `accept_ride_with_bundle` instead of a client-side rides update.
- `src/pages/AdminSettings.tsx`: bundle prices are displayed read-only against the locked catalog.
- `src/pages/AdminBundles.tsx`: bundle editing is removed and the catalog is read-only.
- `src/pages/PassengerHome.tsx` and `src/components/PassengerSafetyModal.tsx`: removed Paystack passenger ride payment selection; riders choose direct Cash or Card payment.
- `src/components/NavigationMenu.tsx`, `src/pages/TermsPage.tsx`, `src/pages/LandingPage.tsx`, finance/admin screens: fare earnings and payment descriptions updated for the bundle model.
- `supabase/functions/start-bundle-checkout`, `verify-bundle-payment`, `bundle-paystack-webhook`, and `_shared/bundle-payments.ts`: real server-side Paystack flow with signed webhook and amount/currency/reference/metadata checks.
- Removed the old passenger-ride Paystack Edge Function source files. Delete already-deployed legacy ride-payment functions using the commands in `DEPLOYMENT_STEPS.md`.
- `supabase/migrations/20261124000200_bundle_model_paystack.sql`: bundle tables, RLS, acceptance/completion RPCs, commission-zero compatibility, direct cash/card ride payment trigger, and Storage bucket/policies for all six app buckets.

## Required deployment steps
1. Back up the Supabase database and apply `supabase_migration_bundle_model.sql` in SQL Editor after the earlier BuddyRide migrations.
2. Apply `20261205000200_lock_exact_bundle_catalog.sql`. It seeds only the exact published tiers and locks `bundle_prices` against application/database edits.
3. Set `APP_BASE_URL=https://buddyride.co.za` and `PAYSTACK_SECRET_KEY` as Supabase Edge Function secrets. Never expose the secret as a `VITE_` variable.
4. Deploy `start-bundle-checkout`, `verify-bundle-payment`, and `bundle-paystack-webhook` (webhook with `--no-verify-jwt`). Configure the Paystack webhook to the bundle webhook URL.
5. Delete legacy ride-payment functions if they were previously deployed.
6. Test with Paystack test credentials and separate passenger, approved driver, and admin accounts before enabling live mode.

## Verification status
- Node regression tests: 13 passed, 0 failed.
- Production TypeScript/Vite build: not verified. `npm ci` timed out in this environment and the project dependencies were not installed, so no successful build claim is made.
- SQL was reviewed structurally but was not executed against the user's live Supabase database. Run it against a backup/staging project first and inspect any schema-specific migration error before production.
- Paystack, RLS, Storage and trip lifecycle have not been live-tested against the user's Supabase project.
