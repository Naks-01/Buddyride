/// <reference types="vite/client" />

interface ImportMetaEnv {
  // FIXED: Was all optional (?) - TS allowed `import.meta.env.VITE_SUPABASE_URL` to be undefined, then supabase client was created with undefined URL and failed at runtime with cryptic error. Now required - missing env fails at build / type-check, not in user's phone.
  readonly VITE_SUPABASE_URL: string
  readonly VITE_SUPABASE_ANON_KEY: string

  // Maps - app uses Mapbox ([lng, lat]) for pickup/drop-off + driver map.
  // FIXED: Removed duplicate VITE_MAPBOX_TOKEN - was two names for same key, .env could have one and code read the other -> blank map
  readonly VITE_MAPBOX_ACCESS_TOKEN: string
  // FIXED: Was optional - TomTom is used for routing / fare. Missing key silently fell back to straight-line routes with wrong fares. Now required.
  readonly VITE_TOMTOM_API_KEY: string

  // Payments - Paystack public key only. Never put secret / service_role keys here, they ship to the browser.
  readonly VITE_PAYSTACK_PUBLIC_KEY?: string

  // App
  readonly VITE_APP_URL?: string
  readonly VITE_APP_NAME?: string

  // Optional - only if you actually use them
  readonly VITE_WHATSAPP_NUMBER?: string
  readonly VITE_SUPPORT_PHONE?: string
  readonly VITE_SUPPORT_EMAIL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}