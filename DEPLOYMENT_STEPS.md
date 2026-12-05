# BuddyRide1 – deployment steps for the repair

## Migration safety warning

- Back up the live database and Storage before any SQL change.
- Apply only the timestamped migrations in the intended order after checking the Supabase migration history.
- `supabase/legacy-migrations/` is historical reference only; do not run those scripts.
- The former `20261108000100_storage_and_admin_hardening.sql` draft was destructive. It has been replaced in this source package with a non-destructive no-op. If that old draft was already executed on a live project, this replacement cannot restore deleted tables or files; check the live database and backups.
- Do not run `supabase/schema.sql` over a populated production database as a reset. Use a staging project first.
- The checked-in schema and migrations do not define `public.service_zones`. Rider fare quotes and booking now require active zone rows with verified `latitude`, `longitude`, `radius_km`, and `is_active` values. Verify the live table and its RLS policies, or provision it through your approved database process, before deploying.

## 1. Apply pending SQL migrations

In Supabase Dashboard → SQL Editor, apply all pending timestamped migrations
in order after checking the Supabase migration history. Confirm that
`20261205000100_remove_unrated_profile_defaults.sql` runs after the ride
ratings migrations. Do not apply only the file below if other migrations are
pending.

`supabase/migrations/20261117000100_launch_critical_fixes.sql`

Run it only after the existing BuddyRide migrations have been applied in order. Back up the database first and test this migration in a staging project before production. It removes the legacy plaintext `sms_otps.code` column and prevents new passenger/driver profiles from being inserted without a recently verified phone number.

## 2. Set Supabase Edge Function secrets

Set these as Supabase Edge Function secrets. Do not put them in `.env.local`, Vercel browser variables, or any `VITE_` variable.

- `APP_BASE_URL` – `https://buddyride.co.za`
- `TOMTOM_API_KEY` – server-side TomTom Routing API key
- `OTP_HASH_SECRET` – a long, randomly generated secret used to hash OTPs
- `SMSMESSENGER_USERNAME` – SMSMessenger account email/username
- `SMSMESSENGER_API_KEY` – SMSMessenger API key/token
- `PAYSTACK_SECRET_KEY` – Paystack secret key (test key in staging)

Example (replace every placeholder locally; never paste actual secrets into chat):

```bash
supabase secrets set APP_BASE_URL=https://buddyride.co.za TOMTOM_API_KEY=YOUR_TOMTOM_SERVER_KEY OTP_HASH_SECRET=YOUR_LONG_RANDOM_SECRET SMSMESSENGER_USERNAME=YOUR_SMSMESSENGER_ACCOUNT_EMAIL SMSMESSENGER_API_KEY=YOUR_SMSMESSENGER_API_KEY PAYSTACK_SECRET_KEY=YOUR_PAYSTACK_SECRET
```

## 3. Deploy Edge Functions

Link the CLI to the correct Supabase project first. Then deploy:

```bash
supabase functions deploy calculate-fare
supabase functions deploy send-sms-otp
supabase functions deploy verify-sms-otp
```

Configure the Paystack webhook in the Paystack dashboard to the deployed `bundle-paystack-webhook` URL. The webhook validates the Paystack signature and verifies bundle payment only.

## 4. Configure frontend environment variables

Set these for local development and the Vercel production build:

```dotenv
VITE_SUPABASE_URL=YOUR_SUPABASE_PROJECT_URL
VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_KEY
VITE_TOMTOM_API_KEY=YOUR_TOMTOM_API_KEY
```

The server-side fare function requires `TOMTOM_API_KEY`. The browser map uses `VITE_TOMTOM_API_KEY`; restrict that key in the TomTom console where supported.

## 5. Clean install and build

From the project folder:

```bash
npm ci
npm test
npm run build
```

The supplied ZIP deliberately excludes `node_modules`; do not copy the old `node_modules` folder from the uploaded archive. `npm ci` recreates platform-specific optional dependencies for your computer.

## 6. Required staging checks

- Sign up a passenger with SMS OTP; confirm an incorrect, expired, and over-attempted OTP is rejected.
- Confirm a profile cannot be created with an unverified phone number.
- Submit passenger selfie + ID details; confirm passenger remains pending until admin approval.
- Confirm pending/rejected passenger ride insert is rejected by the database.
- Approve passenger; calculate a server quote; book a cash or card ride; confirm the assigned driver receives payment directly.
- Confirm active service zones load for riders and drivers, and that pickup/destination coordinates outside configured zone radii are rejected by both the app and `calculate-fare`.
- Buy a driver bundle with Paystack test mode; test success, cancellation, failure, duplicate webhook and callback refresh.
- Close the offered driver's app; confirm the scheduled recovery function reassigns the expired offer.
- Submit passenger and driver SOS; confirm reports appear in Admin → SOS Support and include the available coordinates.
- Verify document storage buckets are private and test owner/admin-only access with separate accounts.
- Confirm manual EFT payout reconciliation and support staffing. Do not represent payouts or SOS response as automated.

## Driver bundle payments (Paystack only)

Apply `supabase/migrations/20261124000200_bundle_model_paystack.sql`, then `supabase/migrations/20261205000200_lock_exact_bundle_catalog.sql` after the other BuddyRide migrations. The second migration installs the exact locked 30-day catalog:

- Buddy Lite (2 seats): 5/R25, 8/R35, 12/R50
- Buddy (4 seats): 5/R30, 8/R45, 12/R65, 35/R130
- Buddy XL (7 seats): 5/R40, 8/R60, 35/R180

Trips under 100 km consume 1 credit; trips of 100 km or more consume 2 credits.

Set the Edge Function secrets (never put the Paystack secret in VITE_ browser variables):

```sh
supabase secrets set APP_BASE_URL=https://buddyride.co.za PAYSTACK_SECRET_KEY=YOUR_PAYSTACK_SECRET
```

Deploy:

```sh
supabase functions deploy start-bundle-checkout
supabase functions deploy verify-bundle-payment
supabase functions deploy bundle-paystack-webhook --no-verify-jwt
```

Configure the Paystack webhook URL as `https://YOUR_PROJECT_REF.supabase.co/functions/v1/bundle-paystack-webhook`. The webhook validates the Paystack HMAC signature and independently verifies the transaction amount, currency, reference and metadata before activating credits. Passenger rides are paid directly to the driver in cash or card; Paystack is not used for ride fares.

Legacy ride-payment functions must be removed from the hosted Supabase project if previously deployed: `supabase functions delete start-paystack-checkout`, `supabase functions delete verify-paystack-payment`, and `supabase functions delete paystack-webhook`. Passenger trips are paid directly to the driver in cash or card.
