import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const isSupabaseConfigured = Boolean(url && anonKey)

if (!isSupabaseConfigured) {
  console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY - check Vercel Env Vars + .env.local')
}

// FIX PRODUCTION: Never throw on import - main.tsx needs to import isSupabaseConfigured
// to show the config screen. If we throw here, app white-screens before that screen.
// Use safe placeholder only so createClient does not crash - main.tsx blocks all real calls.
const safeUrl = url || 'https://placeholder.supabase.co'
const safeKey = anonKey || 'placeholder-anon-key'

export const supabase = createClient(safeUrl, safeKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    flowType: 'pkce',
    storageKey: 'buddyride-auth',
    storage: typeof window !== 'undefined' ? window.localStorage : undefined,
  },
  global: {
    headers: { 'x-client-info': 'buddyride-web' },
  },
})

export type Role = 'passenger' | 'rider' | 'driver' | 'admin'
export type DriverDocumentStatus = 'PENDING' | 'APPROVED' | 'REJECTED'

export type DriverDocument = {
  id: string
  driver_id: string
  doc_type: string
  document_type?: string | null
  file_url: string
  document_url?: string | null
  document_date?: string | null
  file_path: string | null
  storage_path: string | null
  file_name: string | null
  status: DriverDocumentStatus | string
  rejection_reason: string | null
  reviewed_at: string | null
  reviewed_by: string | null
  expiry_date: string | null
  prdp_number?: string | null
  document_hash?: string | null
  created_at: string
  updated_at?: string | null
}

export type Profile = {
  id: string
  email: string | null
  role: Role
  full_name: string | null
  first_name?: string | null
  last_name?: string | null
  phone: string | null
  phone_number?: string | null
  avatar_url: string | null
  selfie_url?: string | null
  id_document_url?: string | null
  id_number?: string | null
  licence_number?: string | null
  driver_licence_number?: string | null
  id_verification_method?: 'id_number' | 'id_photo' | null
  id_verified?: boolean | null
  is_verified?: boolean | null
  verification_status?: string | null
  verification_rejection_reason?: string | null
  verified_at?: string | null
  is_banned?: boolean | null
  is_online?: boolean | null
  search_radius_km?: number | null
  current_lat?: number | null
  current_lng?: number | null
  wallet_balance?: number | null
  trips_completed?: number | null
  rating?: number | null
  car_model?: string | null
  car_plate?: string | null
  car_color?: string | null
  bank_name?: string | null
  bank_account_holder?: string | null
  bank_account_number?: string | null
  bank_branch_code?: string | null
  city?: string | null
  created_at?: string | null
  updated_at?: string | null
}

export type DriverProfile = {
  id: string
  user_id: string
  tier?: string | null
  driver_score?: number | null
  rating?: number | null
  acceptance_rate?: number | null
  cancellation_rate?: number | null
  is_online?: boolean | null
  current_lat?: number | null
  current_lng?: number | null
  car_model?: string | null
  car_plate?: string | null
  car_color?: string | null
  created_at?: string | null
  updated_at?: string | null
}

export type RideStatus =
  | 'searching'
  | 'awaiting_payment'
  | 'driver_assigned'
  | 'accepted'
  | 'driver_arriving'
  | 'arrived'
  | 'picked_up'
  | 'en_route'
  | 'in_progress'
  | 'on_trip'
  | 'driving_to_destination'
  | 'completed'
  | 'rated'
  | 'closed'
  | 'cancelled'

export type Ride = {
  id: string
  passenger_id: string
  driver_id: string | null
  pickup_address: string
  dropoff_address: string
  pickup_lat: number
  pickup_lng: number
  dropoff_lat: number
  dropoff_lng: number
  distance_km: number
  duration_min?: number | null
  fare: number
  booking_fee?: number | null
  status: RideStatus
  ride_category?: string | null
  payment_method?: 'cash' | 'card' | null
  payment_status?: 'awaiting_payment' | 'paid' | 'cash_due' | 'card_due' | 'failed' | 'refunded' | null
  payment_reference?: string | null
  fare_quote_id?: string | null
  offered_driver_id?: string | null
  offer_expires_at?: string | null
  tried_driver_ids?: string[] | null
  route_polyline?: string | null
  distance_meters?: number | null
  duration_seconds?: number | null
  cancel_reason?: string | null
  cancelled_reason?: string | null
  cancelled_by?: string | null
  cancelled_at?: string | null
  cancellation_fee?: number | null
  accepted_at?: string | null
  arrived_at?: string | null
  started_at?: string | null
  completed_at?: string | null
  ended_at?: string | null
  created_at?: string
  updated_at?: string | null
  passenger_name?: string | null
  driver_name?: string | null
  driver_lat?: number | null
  driver_lng?: number | null
  driver_rating?: number | null
  rated?: boolean
}

export const RIDE_SELECT_COLUMNS = 'id,passenger_id,fare_quote_id,driver_id,pickup_address,dropoff_address,pickup_lat,pickup_lng,dropoff_lat,dropoff_lng,distance_km,duration_min,fare,booking_fee,total_fare,driver_earnings,buddyride_commission,offer_expires_at,offered_driver_id,tried_driver_ids,payment_method,payment_status,payment_reference,ride_category,cancelled_by,cancel_reason,cancelled_reason,cancellation_fee,driver_lat,driver_lng,driver_rating,rated,status,created_at,accepted_at,started_at,completed_at,cancelled_at'

export type EmergencyLog = {
  id: string
  ride_id: string | null
  driver_id: string | null
  passenger_id?: string | null
  lat: number | null
  lng: number | null
  created_at?: string | null
}

export type Complaint = {
  id: string
  ride_id: string | null
  driver_id: string | null
  passenger_id?: string | null
  reason: string | null
  created_at?: string | null
}

export async function getOwnerId(fallbackId?: string | null): Promise<string | null> {
  const { data: { user } } = await supabase.auth.getUser()
  return user?.id || fallbackId || null
}

export function updateRide(rideId: string, patch: Partial<Ride> & Record<string, any>) {
  return supabase.from('rides').update(patch as any).eq('id', rideId) as any
}

export function getRide(rideId: string) {
  return supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('id', rideId).single() as any
}

export function createRide(payload: Partial<Ride> & Record<string, any>) {
  return supabase.from('rides').insert(payload as any).select(RIDE_SELECT_COLUMNS).single() as any
}

// ===== FIX PAYSTACK: Direct fetch helper - replaces supabase.functions.invoke() =====
export async function startPaystackCheckout(payload: { amount: number, email: string, ride_id?: string, bundle_type?: string }) {
  if (!url || !anonKey) throw new Error('Supabase not configured');
  const res = await fetch(`${url}/functions/v1/start-paystack-checkout`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': anonKey,
      'Authorization': `Bearer ${anonKey}`
    },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Paystack checkout failed');
  return data as { authorization_url: string, reference: string };
}

export async function verifyPaystackPayment(reference: string) {
  if (!url || !anonKey) throw new Error('Supabase not configured');
  const res = await fetch(`${url}/functions/v1/verify-paystack`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': anonKey,
      'Authorization': `Bearer ${anonKey}`
    },
    body: JSON.stringify({ reference })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Verify failed');
  return data;
}