import { supabase } from './supabase'

export const LIMPOPO_ZONE_KEYWORDS: Record<string, string[]> = {
  'Polokwane CBD': ['polokwane', 'ladanna', 'flora park', 'fauna park', 'ivory park', 'sterpark'],
  'Seshego': ['seshego'],
  'Mankweng': ['mankweng', 'turfloop', 'university of limpopo'],
  'Lebowakgomo': ['lebowakgomo'],
  'Tzaneen': ['tzaneen', 'letsitele', 'nkowankowa', 'lenyenye'],
  'Giyani': ['giyani', 'dzumeri', 'malamulele', 'giyani town'],
  'Thohoyandou': ['thohoyandou', 'sibasa', 'venda'],
  'Musina': ['musina', 'beitbridge', 'beit bridge'],
  'Makhado': ['makhado', 'louis trichardt'],
  'Bela-Bela': ['bela-bela', 'warmbaths'],
  'Mokopane': ['mokopane', 'potgietersrus', 'mahwelereng'],
  'Burgersfort': ['burgersfort', 'steelpoort', 'tubase'],
  'Phalaborwa': ['phalaborwa', 'namakgale', 'loloka'],
  'Lephalale': ['lephalale', 'ellisras', 'marapong'],
}

function normalizeName(s: string) {
  return String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, ' ').trim()
}

export async function findZoneForPickup(pickupText: string) {
  if (!pickupText?.trim()) return null
  const lower = pickupText.toLowerCase().trim()
  const { data: zones, error } = await supabase.from('service_zones').select('id,name').eq('is_active', true)
  if (error || !zones || zones.length === 0) return null

  const sorted = [...zones].sort((a,b) => b.name.length - a.name.length)
  const exact = sorted.find(z => lower.includes(z.name.toLowerCase()))
  if (exact) return exact

  let best: typeof zones[0] | null = null
  let bestLen = 0
  for (const z of zones) {
    // FIXED: Was exact key lookup LIMPOPO_ZONE_KEYWORDS[z.name] - DB name "Polokwane" != key "Polokwane CBD", so keywords never matched and zone returned null. Now normalized / partial key match.
    const normZone = normalizeName(z.name)
    let keywords: string[] = LIMPOPO_ZONE_KEYWORDS[z.name] || []
    if (!keywords.length) {
      for (const [key, kws] of Object.entries(LIMPOPO_ZONE_KEYWORDS)) {
        const normKey = normalizeName(key)
        if (normZone === normKey || normZone.includes(normKey) || normKey.includes(normZone)) { keywords = kws; break }
      }
    }
    for (const kw of keywords) {
      // FIXED: Was lower.includes(kw) - "giyani" matched inside "magiyani street" etc. Now word-boundary match.
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      if (new RegExp(`\\b${escaped}\\b`).test(lower) && kw.length > bestLen) {
        best = z
        bestLen = kw.length
      }
    }
  }
  return best
}

export async function getDriversInZone(zoneId: string, rideType?: string) {
  if (!zoneId) return []
  let { data: vehicles, error } = await supabase
    .from('driver_vehicles')
    .select('driver_id, service_zones, ride_type, make_model, colour, registration')
    .contains('service_zones', [zoneId])

  if (error) { console.error(error); return [] }

  if (!vehicles?.length) {
    const { data: zoneRow } = await supabase.from('service_zones').select('name').eq('id', zoneId).single()
    if (zoneRow) {
      const retry = await supabase.from('driver_vehicles')
        .select('driver_id, service_zones, ride_type, make_model, colour, registration')
        .contains('service_zones', [zoneRow.name])
      vehicles = retry.data || []
    }
  }

  if (!vehicles?.length) return []

  // FIXED: Was ignoring rideType - XL request could get a Go hatchback. Now filter when rideType given, fallback to all if no exact match (don't return 0 drivers).
  if (rideType) {
    const norm = String(rideType).toLowerCase().trim()
    const matched = (vehicles as any[]).filter(v => String(v.ride_type || '').toLowerCase().trim() === norm)
    if (matched.length) vehicles = matched as any
  }

  const driverIds = [...new Set(vehicles.map(v => v.driver_id))]

  const { data: profiles } = await supabase
    .from('profiles')
    .select('id, full_name, avatar_url, verification_status')
    .in('id', driverIds)
    // FIXED: Was only 'approved' - drivers with 'verified' / 'active' / 'verified_driver' (all valid per driverRouting) were excluded, "No drivers online" even with drivers online
    .in('verification_status', ['approved', 'verified', 'active', 'verified_driver'])

  if (!profiles?.length) return []

  const { data: online } = await supabase
    .from('driver_locations')
    .select('driver_id')
    .in('driver_id', driverIds)
    .eq('is_online', true)

  const onlineIds = new Set(online?.map(o => o.driver_id) || [])
  const shouldFilterOnline = (online?.length || 0) > 0 || (await supabase.from('driver_locations').select('driver_id', { count: 'exact', head: true })).count! > 0

  return vehicles
    .filter(v => !shouldFilterOnline || onlineIds.has(v.driver_id))
    .map(v => ({
      ...v,
      profile: profiles?.find(p => p.id === v.driver_id),
    }))
    .filter(v => v.profile)
}

export async function requestRideInZone(params: {
  passengerId: string
  pickupText: string
  dropoffText: string
  rideType: string
  fare: number
}) {
  if (!params.passengerId) throw new Error('You must be logged in to request a ride.')
  if (!params.pickupText?.trim() || !params.dropoffText?.trim()) throw new Error('Please enter pickup and dropoff.')
  if (!Number.isFinite(params.fare) || params.fare <= 0) throw new Error('Invalid fare.')

  const zone = await findZoneForPickup(params.pickupText)
  if (!zone) throw new Error('We do not serve this pickup area yet. Try Polokwane CBD.')

  const drivers = await getDriversInZone(zone.id, params.rideType)
  if (drivers.length === 0) {
    throw new Error(`No drivers online in ${zone.name} right now. Try again in a few minutes.`)
  }

  const { data: ride, error } = await supabase.from('rides').insert({
    passenger_id: params.passengerId,
    pickup_address: params.pickupText,
    dropoff_address: params.dropoffText,
    pickup_zone_id: zone.id,
    pickup_zone_name: zone.name,
    ride_type: params.rideType,
    fare: params.fare,
    // FIXED: Was 'requested' - realtime subscribeToDriverRequests listens for status=eq.pending, and updateRide/acceptRideAtomic treat 'pending' as the new-ride state. 'requested' rides were invisible to drivers.
    status: 'pending',
  }).select().single()

  if (error) throw error

  const requests = drivers.map(d => ({
    ride_id: ride.id,
    driver_id: d.driver_id,
    status: 'pending',
  }))
  const { error: reqError } = await supabase.from('ride_requests').insert(requests)
  if (reqError) console.error('ride_requests insert failed', reqError)

  return { ride, zone, driversCount: drivers.length, drivers }
}