import { useState, useRef, useEffect } from 'react'
import { BottomSheet } from '../components/BottomSheet'
import { DriverTomTomMap } from '../components/DriverTomTomMap'
import { RideChat } from '../components/RideChat'
import { getTomTomRoute as getRoute } from '../lib/tomtom'
import { createRealtimeChannel } from '../lib/realtime'
import { updateRide } from '../lib/rideUpdates'
import { supabase, RIDE_SELECT_COLUMNS, type Profile, type Ride } from '../lib/supabase'
import { useDriverLocation } from '../hooks/useDriverLocation'
import { useBundle } from '../hooks/useBundle'
import { useVehicleCheck } from '../hooks/useVehicleCheck'
import { useDocsCheck } from '../hooks/useDocsCheck'
import { IncomingRideSheet } from '../hooks/IncomingRideSheet'
import { DriverCancelReasonSheet, type DriverCancellationReason } from '../components/DriverCancelReasonSheet'
import { useGlobalTheme } from '../hooks/useGlobalTheme'
import { REQUIRED_DOCS, normalizeDocType } from '../lib/driverDocuments'
import compressImageFile from '../lib/compressImageFile'
import { playSound, startIncomingLoop } from '../lib/sounds'
import { getRemainingRouteMetrics } from '../lib/routePolyline'

const EXPIRE = 25
const BLUE = '#0066FF'
const CATEGORIES = [
  { id: 'buddy_lite', name: 'Buddy Lite', seats: '2 seats', desc: 'Small car • Cheapest • Base 20 / R6 per km' },
  { id: 'buddy_plus', name: 'Buddy Plus', seats: '4 seats', desc: 'Standard • Most rides • Base 25 / R8 per km' },
  { id: 'buddy_max', name: 'Buddy Max', seats: '6-7 seats', desc: 'XL • Groups & luggage • Base 40 / R12 per km' },
]
const MIN_KM = 2
const MAX_KM = 10

const ALL_DOCS = REQUIRED_DOCS.map(d => ({
  id: normalizeDocType(d.type),
  label: d.label,
  rawType: d.type,
  expiryRequired: (d as any).expiryRequired || false,
  helper: (d as any).helper || '',
}))
const IDENTITY_TYPES = new Set(['profile_photo','selfie','sa_id','drivers_license'].map(normalizeDocType))
const IDENTITY_DOCS = ALL_DOCS.filter(d => IDENTITY_TYPES.has(d.id))
const REST_DOCS = ALL_DOCS.filter(d => !IDENTITY_TYPES.has(d.id))

const normalizeStatus = (raw: string) => {
  const s = String(raw || '').toLowerCase().trim()
  if (['approved', 'verified', 'approve', 'accepted', 'approved_to_drive', 'verified_approved'].includes(s)) return 'verified'
  if (['pending', 'uploaded', 'submitted', 'under_review', 'review'].includes(s)) return 'pending'
  if (['rejected', 'declined', 'invalid'].includes(s)) return 'rejected'
  return 'missing'
}
// FIX: single ride-status normaliser used everywhere
function normalizeRideStatus(raw: any) { return String(raw || '').toLowerCase().trim().replace(/[\s-]+/g, '_') }

function getDocIcon(id: string) {
  if (id.includes('photo') || id === 'profile_photo') return '👤'
  if (id === 'selfie') return '🤳'
  if (id.includes('vehicle')) return '🚗'
  if (id === 'prdp' || id.includes('prdp') || id.includes('pdp')) return '🎫'
  if (id === 'drivers_license' || id === 'sa_id') return '🪪'
  if (id.includes('criminal') || id.includes('police')) return '👮'
  if (id.includes('inspection') || id.includes('safety')) return '✅'
  return '📄'
}

function getDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLon = (lon2 - lon1) * Math.PI / 180
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2)
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

// FIX: TomTom bill cache - same route within 10 mins = 0 extra calls
const driverRouteCache = new Map<string, { at: number, data: any }>()
async function getCachedRoute(from: [number, number], to: [number, number]) {
  const key = `${from[0].toFixed(4)},${from[1].toFixed(4)}->${to[0].toFixed(4)},${to[1].toFixed(4)}`
  const hit = driverRouteCache.get(key)
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data
  const data = await getRoute(from, to)
  driverRouteCache.set(key, { at: Date.now(), data })
  if (driverRouteCache.size > 100) driverRouteCache.delete(driverRouteCache.keys().next().value as string)
  return data
}

// FIX: normalise any route shape -> Feature for map, keep steps/distance for navigation
function toDriverRouteFeature(r: any) {
  if (!r) return undefined
  const coords = r.geometry?.coordinates || r.coordinates || (Array.isArray(r) ? r : null)
  if (!coords || coords.length < 2) return undefined
  const distanceKm = r.distanceKm ?? (typeof r.distance === 'number' ? r.distance / 1000 : undefined)
  const durationMin = r.durationMin ?? (typeof r.duration === 'number' ? r.duration / 60 : undefined)
  return { type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, distanceKm, durationMin, distance: r.distance ?? (distanceKm ? distanceKm * 1000 : undefined), duration: r.duration ?? (durationMin ? durationMin * 60 : undefined), steps: r.steps || [] }
}

function makeStraightRoute(from: [number, number], to: [number, number]) {
  const distanceKm = getDistanceKm(from[1], from[0], to[1], to[0])
  return toDriverRouteFeature({ geometry: { type: 'LineString', coordinates: [from, to] }, distanceKm, durationMin: distanceKm / 30 * 60, steps: [] })
}

function getTurnArrow(step: any): string {
  const t = `${step?.maneuver?.maneuver || ''} ${step?.maneuver?.instruction || ''} ${step?.instruction || ''}`.toLowerCase()
  if (t.includes('u-turn') || t.includes('uturn') || t.includes('make a u')) return '↩'
  if (t.includes('sharp left')) return '↰'
  if (t.includes('sharp right')) return '↱'
  if (t.includes('slight left') || t.includes('keep left') || t.includes('bear left')) return '↖'
  if (t.includes('slight right') || t.includes('keep right') || t.includes('bear right')) return '↗'
  if (t.includes('left')) return '←'
  if (t.includes('right')) return '→'
  if (t.includes('roundabout') || t.includes('circle')) return '↻'
  if (t.includes('arrive') || t.includes('destination') || t.includes('finish')) return '🏁'
  return '↑'
}
function formatTurnDistance(m: number): string {
  if (!Number.isFinite(m) || m <= 0) return ''
  if (m < 100) return `In ${Math.round(m / 10) * 10}m`
  if (m < 1000) return `In ${Math.round(m / 50) * 50}m`
  return `In ${(m / 1000).toFixed(1)}km`
}

export function DriverHome({ profile }: { profile: Profile }) {
  const [ride, setRide] = useState<Ride | null>(null)
  const [incoming, setIncoming] = useState<Ride | null>(null)
  const [incomingExpiresAt, setIncomingExpiresAt] = useState<string | null>(null)
  const incomingRideRef = useRef<Ride | null>(null)
  incomingRideRef.current = incoming
  const [route, setRoute] = useState<any>()
  const [isOnline, setIsOnline] = useState(false)
  const [countdown, setCountdown] = useState(EXPIRE)
  const [showChat, setShowChat] = useState(false)
  const [cancellingRide, setCancellingRide] = useState(false)
  const [showCancelReasonSheet, setShowCancelReasonSheet] = useState(false)
  const timer = useRef<any>(null)
  const incomingSoundLoop = useRef<number | null>(null)
  const [showFix, setShowFix] = useState(false)
  const [showMenu, setShowMenu] = useState(false)
  const [showDocs, setShowDocs] = useState(false)
  const [sheetSnap, setSheetSnap] = useState<25 | 50 | 80 | 90>(25)
  const [allZones, setAllZones] = useState<{id:string, name:string}[]>([])
  const [selectedZones, setSelectedZones] = useState<string[]>([])
  const [selectedRideType, setSelectedRideType] = useState('buddy_lite')
  const [savingFix, setSavingFix] = useState(false)
  const [vMake, setVMake] = useState('')
  const [vModel, setVModel] = useState('')
  const [vColour, setVColour] = useState('')
  const [vReg, setVReg] = useState('')
  const [vYear, setVYear] = useState('')
  const [pickupDistance, setPickupDistance] = useState(MIN_KM)
  const [savingDistance, setSavingDistance] = useState(false)
  const [toast, setToast] = useState('')
  const [todayEarnings, setTodayEarnings] = useState(0)
  const [todayTrips, setTodayTrips] = useState(0)
  const DAILY_GOAL = 500
  const toastTimer = useRef<number | null>(null)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [docsList, setDocsList] = useState<any[]>([])
  const [uploadingDoc, setUploadingDoc] = useState<string | null>(null)
  const [avatarUrl, setAvatarUrl] = useState<string | null>((profile as any).avatar_url || null)
  const [avatarError, setAvatarError] = useState(false)
  const [ratingRide, setRatingRide] = useState<Ride | null>(null)
  const [passengerRating, setPassengerRating] = useState(0)
  const [passengerComment, setPassengerComment] = useState('')
  const [ratingBusy, setRatingBusy] = useState(false)
  const [ratingClosing, setRatingClosing] = useState(false)
  const [passengerName, setPassengerName] = useState('Passenger')
  const [ratingAvailability, setRatingAvailability] = useState<'idle' | 'checking' | 'available' | 'already_rated' | 'error'>('idle')
  const [ratingCheckError, setRatingCheckError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const docInputRefs = useRef<Record<string, HTMLInputElement | null>>({})
  const pickupRef = useRef(MIN_KM)
  pickupRef.current = pickupDistance
  const { theme, setTheme, isDark } = useGlobalTheme()
  const THEME_BG = isDark ? '#0b1120' : '#f5f5f7'
  const THEME_BORDER = isDark ? '#29364a' : 'rgba(0,0,0,0.08)'
  const THEME_TEXT = isDark ? '#f8fafc' : '#111827'
  const THEME_SUB = isDark ? '#aeb9cb' : '#6b7280'
  const { bundleCredits, bundleCount, reloadBundle, loading: bundleLoading } = useBundle(profile.id)
  const { missingFields, missingLabels, vehicleOk, reloadVehicle, vehicle } = useVehicleCheck(profile.id) as any
  const { docsOk: docsOkHook, verified: verifiedHook } = useDocsCheck(profile.id) as any
  const { location: gpsLoc, lastLoc, accuracy: gpsAccuracy, gpsError, requestLocation } = useDriverLocation(profile.id, isOnline, !!ride)
  const location = gpsLoc && gpsLoc[0] !== 0 && gpsLoc[1] !== 0 ? gpsLoc : lastLoc.current
  const locationRef = useRef<[number, number] | null>(null)
  // FIX: update ref in effect, not during render
  useEffect(() => { locationRef.current = location }, [location?.[0], location?.[1]])
  const driverApproved = profile.role === 'driver' && profile.is_verified === true && profile.verification_status === 'approved' && profile.is_banned !== true
  const hasGpsFix = Boolean(location && Number.isFinite(location[0]) && Number.isFinite(location[1]) && location[0] !== 0 && location[1] !== 0 && (gpsAccuracy === null || gpsAccuracy <= 100))
  const [activeStepIndex, setActiveStepIndex] = useState(0)
  const [voiceOn, setVoiceOn] = useState(true)
  const lastSpokenRef = useRef('')
  const ratingOpenedRef = useRef<string | null>(null) // FIX: prevent double rating popup
  const routeRequestRef = useRef(0) // FIX: race guard

  function notifyError(message: string) {
    setToast(message)
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 4500)
  }
  function stopIncomingSoundLoop() {
    if (incomingSoundLoop.current !== null) { window.clearInterval(incomingSoundLoop.current); incomingSoundLoop.current = null }
  }
  async function cancelActiveRide(reason: DriverCancellationReason) {
    if (!ride || cancellingRide) return
    setCancellingRide(true)
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser()
      if (authError) throw authError
      if (!user) throw new Error('Your session has expired. Please log in again.')
      const { data, error } = await supabase.from('rides').update({ status: 'cancelled', cancelled_by: 'driver', cancelled_at: new Date().toISOString(), cancelled_reason: reason, cancellation_fee: 0 }).eq('id', ride.id).eq('driver_id', user.id).select('id,status,cancelled_by,cancelled_at,cancelled_reason,cancellation_fee').maybeSingle()
      if (error) throw error
      if (!data || data.status !== 'cancelled') throw new Error('Ride could not be cancelled. It may already be finished or you may not have permission.')
      setShowCancelReasonSheet(false); setRide(null); setRoute(undefined); setShowChat(false); setActiveStepIndex(0)
    } catch (error) { notifyError(`Could not cancel this trip: ${error instanceof Error ? error.message : String(error)}`) } finally { setCancellingRide(false) }
  }
  async function openDriverRating(completedRide: Ride) {
    if (!['completed', 'rated'].includes(normalizeRideStatus(completedRide.status)) || (completedRide as any).rated) return
    // FIX: don't open twice for same ride
    if (ratingOpenedRef.current === completedRide.id) return
    ratingOpenedRef.current = completedRide.id
    setRatingRide(completedRide); setPassengerRating(0); setPassengerComment(''); setRatingAvailability('checking'); setRatingCheckError('')
    const { data: passengerIdentity, error: passengerError } = await supabase.rpc('get_ride_passenger_identity', { p_ride_id: completedRide.id })
    if (passengerError) notifyError(`Could not load passenger details: ${passengerError.message}`)
    const ridePassengerName = completedRide.passenger_name?.trim() || ''
    setPassengerName(passengerIdentity?.[0]?.full_name?.trim() || (ridePassengerName.toLowerCase() !== 'passenger' ? ridePassengerName : '') || passengerIdentity?.[0]?.email || 'Passenger')
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser()
      if (authError) throw authError
      if (!user) throw new Error('Your session has expired. Please log in again.')
      const [{ data: rating, error: ratingError }, { data: legacyRating, error: legacyError }] = await Promise.all([
        supabase.from('ratings').select('id').eq('ride_id', completedRide.id).eq('from_user_id', user.id).eq('role', 'driver_rates_passenger').maybeSingle(),
        supabase.from('ride_ratings').select('id,driver_rating').eq('ride_id', completedRide.id).eq('driver_id', user.id).maybeSingle(),
      ])
      if (ratingError) throw ratingError
      if (legacyError) throw legacyError
      setRatingAvailability(rating || legacyRating?.driver_rating != null ? 'already_rated' : 'available')
    } catch (error) { setRatingCheckError(error instanceof Error ? error.message : String(error)); setRatingAvailability('error') }
  }
  useEffect(() => () => { if (toastTimer.current !== null) window.clearTimeout(toastTimer.current) }, [])
  const go = (path: string) => { setShowMenu(false); setTimeout(() => { window.location.assign(path) }, 80) }
  async function handlePhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; if (!file) return
    setUploadingPhoto(true)
    try {
      const processedFile = file.type.startsWith('image/') ? await compressImageFile(file) : file
      const path = `${profile.id}/avatar-${Date.now()}.jpg`
      const { error: upErr } = await supabase.storage.from('profile-photos').upload(path, processedFile, { upsert: false, contentType: processedFile.type })
      if (upErr) throw upErr
      const { data } = supabase.storage.from('profile-photos').getPublicUrl(path)
      const finalUrl = `${data.publicUrl}?t=${Date.now()}`
      const { error: profileError } = await supabase.from('profiles').update({ avatar_url: finalUrl } as any).eq('id', profile.id)
      if (profileError) throw profileError
      setAvatarError(false); setAvatarUrl(finalUrl)
    } catch (err: any) { alert('Photo failed: ' + (err.message || '')) } finally { setUploadingPhoto(false); if (e.target) e.target.value = '' }
  }
  async function uploadDoc(type: string, file: File) {
    setUploadingDoc(type)
    try {
      const path = `${profile.id}/${type}-${Date.now()}.${file.type === 'application/pdf' ? 'pdf' : 'jpg'}`
      const { error: upErr } = await supabase.storage.from('driver-documents').upload(path, file, { upsert: false })
      if (upErr) throw upErr
      const documentRef = `driver-documents:${path}`
      const existing = docsList.find((d: any) => normalizeDocType(d.doc_type || d.document_type) === type)
      if (existing) {
        const { error } = await supabase.from('driver_documents').update({ file_url: documentRef, document_url: documentRef, status: 'pending', updated_at: new Date().toISOString() }).eq('id', existing.id)
        if (error) throw error
      } else {
        const { error } = await supabase.from('driver_documents').insert({ driver_id: profile.id, doc_type: type, document_type: type, file_url: documentRef, document_url: documentRef, status: 'pending' })
        if (error) throw error
      }
      const { data: fresh, error: queryError } = await supabase.from('driver_documents').select('*').eq('driver_id', profile.id)
      if (queryError) throw queryError
      if (fresh) setDocsList(fresh)
    } catch (e: any) { alert('Upload failed: ' + e.message) } finally { setUploadingDoc(null) }
  }
  async function savePickupDistance(newDist: number) {
    const clamped = Math.min(MAX_KM, Math.max(MIN_KM, newDist))
    setSavingDistance(true)
    try {
      const { error } = await supabase.from('profiles').update({ search_radius_km: clamped } as any).eq('id', profile.id)
      if (error) throw error
      setPickupDistance(clamped)
    } catch (error) { notifyError(`Could not save pickup settings: ${error instanceof Error ? error.message : String(error)}`) } finally { setSavingDistance(false) }
  }
  useEffect(() => {
    let active = true
    void (async () => {
      try {
      const [vehicleResult, zonesResult, profileResult, documentsResult] = await Promise.all([
        supabase.from('driver_vehicles').select('*').eq('driver_id', profile.id).maybeSingle(),
        supabase.from('service_zones').select('id,name').order('name'),
        supabase.from('profiles').select('*').eq('id', profile.id).maybeSingle(),
        supabase.from('driver_documents').select('*').eq('driver_id', profile.id),
      ])
      const failedQuery = [vehicleResult, zonesResult, profileResult, documentsResult].find(result => result.error)
      if (failedQuery?.error) throw failedQuery.error
      if (!active) return
      const v = vehicleResult.data; const zones = zonesResult.data; const p = profileResult.data; const docs = documentsResult.data
      if (zones) setAllZones(zones as any)
      if (docs) setDocsList(docs)
      if (p) {
        if ((p as any).avatar_url) { setAvatarUrl((p as any).avatar_url); setAvatarError(false) }
        const d = Number((p as any).search_radius_km ?? MIN_KM)
        if (d >= MIN_KM && d <= MAX_KM) setPickupDistance(d)
      }
      const zonesFromV = Array.isArray((v as any)?.service_zones) ? (v as any).service_zones : typeof (v as any)?.service_zones === 'string' ? [(v as any).service_zones] : []
      const zonesFromP = Array.isArray((p as any)?.service_zones) ? (p as any).service_zones : typeof (p as any)?.service_zones === 'string' ? [(p as any).service_zones] : []
      const rawZones = zonesFromV.length ? zonesFromV : zonesFromP
      if (rawZones.length && zones) {
        const normalized = rawZones.map((z: string) => { const match = (zones as any).find((zz: any) => zz.id === z || zz.name === z || zz.name?.toLowerCase() === String(z).toLowerCase()); return match ? match.id : z })
        setSelectedZones(normalized)
      } else if (rawZones.length) setSelectedZones(rawZones)
      const rt = (v as any)?.ride_type || (p as any)?.ride_type
      if (rt) { const found = CATEGORIES.find(c => c.id === rt || c.name === rt || String(rt).toLowerCase() === c.name.toLowerCase()); if (found) setSelectedRideType(found.id) }
      const mergedV: any = { ...(p || {}), ...(v || {}), ...(vehicle || {}) }
      if (mergedV.vehicle_make || mergedV.make_model) setVMake(mergedV.vehicle_make || String(mergedV.make_model || '').split(' ')[0] || '')
      if (mergedV.vehicle_model) setVModel(mergedV.vehicle_model)
      else if (mergedV.make_model && String(mergedV.make_model).split(' ').length > 1) setVModel(String(mergedV.make_model).split(' ').slice(1).join(' '))
      if (mergedV.vehicle_color || mergedV.vehicle_colour || mergedV.colour || mergedV.color) setVColour(mergedV.vehicle_color || mergedV.vehicle_colour || mergedV.colour || mergedV.color)
      if (mergedV.vehicle_registration || mergedV.registration) setVReg(mergedV.vehicle_registration || mergedV.registration)
      if (mergedV.vehicle_year || mergedV.year) setVYear(String(mergedV.vehicle_year || mergedV.year))
      } catch (error) { if (active) notifyError(`Could not load driver details: ${error instanceof Error ? error.message : String(error)}`) }
    })()
    return () => { active = false }
  }, [profile.id, vehicle])
  const hasZones = selectedZones.length > 0
  const hasRideType = Boolean(selectedRideType)
  const needsFix = (missingFields || []).length > 0
  const getDocStatus = (docId: string) => { const found = docsList.find((d: any) => normalizeDocType(d.doc_type || d.document_type) === docId); if (!found) return 'missing'; return normalizeStatus(found.status) }
  const identityDoneCount = IDENTITY_DOCS.filter(d => getDocStatus(d.id) !== 'missing').length
  const identityVerifiedCount = IDENTITY_DOCS.filter(d => getDocStatus(d.id) === 'verified').length
  const restDoneCount = REST_DOCS.filter(d => getDocStatus(d.id) !== 'missing').length
  const restVerifiedCount = REST_DOCS.filter(d => getDocStatus(d.id) === 'verified').length
  const totalDone = identityDoneCount + restDoneCount
  const totalVerified = identityVerifiedCount + restVerifiedCount
  const totalCount = ALL_DOCS.length
  const docsOk = totalDone === totalCount
  const verified = totalVerified === totalCount
  const canGoOnline = docsOk && verified && vehicleOk && hasZones && hasRideType
  async function saveFix() {
    if (!hasZones) { alert('Pick at least 1 Service Area'); return }
    if (!hasRideType) { alert('Pick a Ride Type'); return }
    if (!vMake || !vModel || !vReg) { alert('Fill Vehicle Make, Model, Registration'); return }
    setSavingFix(true)
    try {
      const payloadVehicles = { driver_id: profile.id, service_zones: selectedZones, ride_type: selectedRideType, vehicle_make: vMake, vehicle_model: vModel, vehicle_color: vColour, vehicle_colour: vColour, vehicle_registration: vReg, vehicle_year: vYear ? Number(vYear) : null, make_model: `${vMake} ${vModel}`.trim(), vehicle_make_model: `${vMake} ${vModel}`.trim(), colour: vColour, registration: vReg, year: vYear ? Number(vYear) : null, updated_at: new Date().toISOString() }
      const { data: existing } = await supabase.from('driver_vehicles').select('driver_id').eq('driver_id', profile.id).maybeSingle()
      const { error: vErr } = existing ? await supabase.from('driver_vehicles').update(payloadVehicles).eq('driver_id', profile.id) : await supabase.from('driver_vehicles').insert(payloadVehicles)
      if (vErr) throw vErr
      await supabase.from('profiles').update({ service_zones: selectedZones, ride_type: selectedRideType, vehicle_make: vMake, vehicle_model: vModel, vehicle_color: vColour, vehicle_colour: vColour, vehicle_registration: vReg, vehicle_year: vYear ? Number(vYear) : null } as any).eq('id', profile.id)
      if (reloadVehicle) await reloadVehicle()
      setShowFix(false)
      if ((bundleCredits ?? 0) <= 0) { go('/driver/bundle'); return }
    } catch (e: any) { alert(e.message || 'Could not save') } finally { setSavingFix(false) }
  }
  async function toggleOnline() {
    try {
      if (!isOnline && ratingRide) { notifyError('Submit the passenger rating before accepting new requests.'); return }
      if (!isOnline) {
        const [profileResult, vehicleResult, bundlesResult] = await Promise.all([
          supabase.from('profiles').select('role,is_verified,verification_status,is_banned,ride_type').eq('id', profile.id).single(),
          supabase.from('driver_vehicles').select('ride_type').eq('driver_id', profile.id).maybeSingle(),
          supabase.from('driver_bundles').select('trips_remaining,category').eq('driver_id', profile.id).eq('status', 'active').gt('trips_remaining', 0).gt('expires_at', new Date().toISOString()),
        ])
        const failedQuery = [profileResult, vehicleResult, bundlesResult].find(result => result.error)
        if (failedQuery?.error) throw failedQuery.error
        const currentProfile = profileResult.data
        if (currentProfile.role !== 'driver' || currentProfile.is_verified !== true || currentProfile.verification_status !== 'approved' || currentProfile.is_banned) { notifyError('Your driver account is waiting for admin approval.'); return }
        const categoryRaw = vehicleResult.data?.ride_type || currentProfile.ride_type || selectedRideType
        const category = CATEGORIES.find(item => item.id === categoryRaw || item.name.toLowerCase() === String(categoryRaw).toLowerCase())?.id
        const currentCredits = (bundlesResult.data || []).filter(bundle => bundle.category === category).reduce((sum, bundle) => sum + Number(bundle.trips_remaining || 0), 0)
        if (currentCredits <= 0) { go('/driver/bundle'); return }
        if (!hasGpsFix || !location) { notifyError('Waiting for a valid GPS location. Enable location services and try again.'); return }
        if (needsFix || !docsOk || !verified) { notifyError('Complete and get approval for all required driver documents before going online.'); setShowMenu(true); setTimeout(() => setShowDocs(true), 200); return }
      }
      const next = !isOnline
      const coords = location || lastLoc.current
      if (!coords) throw new Error('A current GPS location is required to update availability.')
      const statusSaved = await safeUpsertDriverStatus({ driver_id: profile.id, lat: coords[1], lng: coords[0], is_online: next, updated_at: new Date().toISOString() })
      if (!statusSaved) throw new Error('Could not save your availability to the dispatch system. Check your connection and try again.')
      setIsOnline(next)
    } catch (error) { notifyError(`Could not update your availability: ${error instanceof Error ? error.message : String(error)}`) }
  }
  async function safeUpsertDriverStatus(payload: any): Promise<boolean> {
    try { const { error } = await supabase.from('driver_status').upsert(payload, { onConflict: 'driver_id' }); if (error) throw error; return true } catch (error) { console.error('Driver availability update failed:', error); return false }
  }
  async function accept(id: string) {
    clearInterval(timer.current); timer.current = null
    stopIncomingSoundLoop(); playSound('incoming')
    try {
      const { error } = await supabase.rpc('accept_ride_with_bundle', { p_ride_id: id })
      if (error) { if (String(error.message || '').includes('NO_CREDITS')) { go('/driver/bundle'); return } throw error }
      const { data, error: rideError } = await supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('id', id).single()
      if (rideError) throw rideError
      if (!data) throw new Error('The accepted ride could not be loaded.')
      setRide(data as Ride); setIsOnline(false); setIncoming(null); setIncomingExpiresAt(null); setActiveStepIndex(0); setCountdown(EXPIRE); await reloadBundle()
    } catch (error) { notifyError(`Could not accept this ride: ${error instanceof Error ? error.message : String(error)}`) }
  }
  async function decline(id: string) {
    clearInterval(timer.current); timer.current = null
    stopIncomingSoundLoop()
    try {
      const { error } = await supabase.rpc('decline_ride', { ride_id_param: id, driver_id_param: profile.id })
      if (error) throw error
      setIncoming(null); setIncomingExpiresAt(null); setCountdown(EXPIRE)
    } catch (error) { notifyError(`Could not decline this ride: ${error instanceof Error ? error.message : String(error)}`) }
  }
  async function handleTripAction() {
    if (!ride) return
    const status = normalizeRideStatus(ride.status)
    if (status === 'cancelled') { notifyError('Cannot complete a cancelled ride.'); return }
    try {
      if (status === 'accepted') {
        const coords = location || lastLoc.current
        if (!coords) { notifyError('Waiting for a valid GPS location before confirming arrival.'); return }
        const distanceMeters = getDistanceKm(coords[1], coords[0], Number(ride.pickup_lat), Number(ride.pickup_lng)) * 1000
        if (!Number.isFinite(distanceMeters) || distanceMeters > 50) { notifyError(`Move within 50 metres of the pickup. You are about ${Math.round(distanceMeters)} metres away.`); return }
        const arrivedRide = await updateRide(ride.id, { status: 'arrived' }); setRide(arrivedRide); return
      }
      if (status === 'arrived') { const startedRide = await updateRide(ride.id, { status: 'in_progress' }); setRide(startedRide); setActiveStepIndex(0); return }
      if (status === 'in_progress') {
        const { error } = await supabase.rpc('complete_ride', { p_ride_id: ride.id })
        if (error) throw error
        const { data, error: queryError } = await supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('id', ride.id).single()
        if (queryError) throw queryError
        if (!data || normalizeRideStatus(data.status) !== 'completed') throw new Error('The ride was not completed.')
        void openDriverRating(data as Ride); setRide(null); setRoute(undefined); setShowChat(false); setIsOnline(false); setActiveStepIndex(0); await reloadBundle(); return
      }
      notifyError(`This ride cannot advance from "${status}".`)
    } catch (error) { notifyError(`Could not update the ride: ${error instanceof Error ? error.message : String(error)}`) }
  }
  async function submitPassengerRating() {
    if (!ratingRide) return
    if (!['completed', 'rated'].includes(normalizeRideStatus(ratingRide.status)) || ratingAvailability !== 'available') { notifyError('Only unrated completed rides can be rated.'); return }
    if (passengerRating === 0) { notifyError('Select a star rating before submitting.'); return }
    if (passengerRating < 4 && !passengerComment.trim()) { notifyError('Add a comment for ratings below 4 stars.'); return }
    setRatingBusy(true)
    try {
      const { error } = await supabase.rpc('submit_ride_rating', { p_ride_id: ratingRide.id, p_rating: passengerRating, p_comment: passengerComment.trim() || null })
      if (error) throw error
      ratingOpenedRef.current = null; setRatingRide(null); setPassengerRating(0); setPassengerComment('')
    } catch (error) { notifyError(`Could not submit passenger rating: ${error instanceof Error ? error.message : String(error)}`) } finally { setRatingBusy(false) }
  }
  async function closeDriverRating() {
    if (!ratingRide || ratingClosing) return
    setRatingClosing(true)
    try {
      // FIX: do NOT mark rated=true if driver didn't rate - only close the popup
      const { data, error } = await supabase.from('rides').update({ status: 'closed' }).eq('id', ratingRide.id).eq('driver_id', profile.id).select('id').maybeSingle()
      if (error) throw error
      if (!data) throw new Error('The completed ride could not be closed.')
      ratingOpenedRef.current = null; setRatingRide(null); setRatingAvailability('idle'); setRatingCheckError(''); setPassengerName('Passenger')
    } catch (error) { notifyError(`Could not close this completed ride: ${error instanceof Error ? error.message : String(error)}`) } finally { setRatingClosing(false) }
  }
  useEffect(() => {
    let active = true
    void (async () => {
      // FIX: R2 test hack REMOVED - never auto-close real rides in production
      const { data: activeRide, error: activeRideError } = await supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('driver_id', profile.id).in('status', ['accepted', 'arrived', 'in_progress']).order('created_at', { ascending: false }).limit(1).maybeSingle()
      if (!active) return
      if (activeRideError) { notifyError(`Could not restore your active ride: ${activeRideError.message}`); return }
      if (activeRide) { setRide(activeRide as Ride); setIsOnline(false); return }
      const { data: completedRide, error: completedRideError } = await supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('driver_id', profile.id).in('status', ['completed', 'rated']).eq('rated', false).order('completed_at', { ascending: false }).limit(1).maybeSingle()
      if (!active) return
      if (completedRideError) { notifyError(`Could not check for a pending passenger rating: ${completedRideError.message}`); return }
      if (completedRide && (completedRide as any).driver_rating == null) { void openDriverRating(completedRide as Ride) }
    })()
    return () => { active = false }
  }, [profile.id])
  useEffect(() => {
    if (!ride) return
    const channel = createRealtimeChannel(`driver-ride-${ride.id}`).on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'rides', filter: `id=eq.${ride.id}` }, payload => {
      const updatedRide = payload.new as Ride
      const st = normalizeRideStatus(updatedRide.status)
      if (st === 'completed') { void openDriverRating(updatedRide); setRide(null); setRoute(undefined); setShowChat(false); setIsOnline(false); void reloadBundle() }
      else if (st === 'cancelled') { setRide(null); setRatingRide(null); setRatingAvailability('idle'); setRoute(undefined); setShowChat(false); notifyError('This ride was cancelled.') }
      else { setRide(updatedRide) }
    }).subscribe()
    return () => { void supabase.removeChannel(channel) }
  }, [ride?.id])
  // FIX: reset step index when route/status changes
  useEffect(() => { setActiveStepIndex(0) }, [ride?.id, ride?.status, route?.geometry?.coordinates?.length])
  useEffect(() => {
    if (!ride || !['accepted', 'arrived', 'in_progress'].includes(normalizeRideStatus(ride.status))) { setRoute(undefined); return }
    const navigatingToDropoff = normalizeRideStatus(ride.status) === 'in_progress'
    const destination: [number, number] = navigatingToDropoff ? [Number(ride.dropoff_lng), Number(ride.dropoff_lat)] : [Number(ride.pickup_lng), Number(ride.pickup_lat)]
    if (!destination.every(Number.isFinite)) { setRoute(undefined); notifyError('Could not start navigation because the destination coordinates are invalid.'); return }
    let active = true
    let refreshing = false
    let hasRoute = false
    let hasReportedFailure = false
    let lastOrigin: [number, number] | null = null
    const refreshRoute = async () => {
      if (refreshing) return
      const origin = locationRef.current || lastLoc.current
      if (!origin || !origin.every(Number.isFinite)) return
      // BILL FIX: skip if moved <100m and we already have a route
      if (lastOrigin && hasRoute) {
        const movedM = getDistanceKm(lastOrigin[1], lastOrigin[0], origin[1], origin[0]) * 1000
        if (movedM < 100) return
      }
      refreshing = true
      const myRequest = ++routeRequestRef.current
      const fallbackRoute = makeStraightRoute(origin, destination)
      if (!hasRoute) setRoute(fallbackRoute)
      try {
        const rawRoute = await getCachedRoute(origin, destination)
        if (!active || myRequest !== routeRequestRef.current) return
        const nextRoute = toDriverRouteFeature(rawRoute)
        if (!nextRoute) throw new Error('TomTom returned no route geometry.')
        lastOrigin = origin
        setRoute(nextRoute); hasRoute = true; hasReportedFailure = false
      } catch (error) {
        if (!active || myRequest !== routeRequestRef.current) return
        lastOrigin = origin
        setRoute(fallbackRoute); hasRoute = true
        if (!hasReportedFailure) { notifyError(`TomTom directions unavailable; showing a direct route instead: ${error instanceof Error ? error.message : String(error)}`); hasReportedFailure = true }
      } finally { refreshing = false }
    }
    void refreshRoute()
    // BILL FIX: 30s not 15s, + moved-only check above
    const interval = window.setInterval(() => { void refreshRoute() }, 30000)
    return () => { active = false; window.clearInterval(interval) }
    // FIX: deps only ride id/status - NOT Boolean(location) - stops restart on GPS drift
  }, [ride?.id, ride?.status])
  useEffect(() => {
    if (!incoming) return
    let active = true
    const expiry = Date.parse(incomingExpiresAt || '') || Date.now() + EXPIRE * 1000
    const updateCountdown = () => Math.max(0, Math.ceil((expiry - Date.now()) / 1000))
    setCountdown(updateCountdown())
    const incomingId = incoming.id
    timer.current = window.setInterval(() => {
      if (!active) return
      const remaining = updateCountdown(); setCountdown(remaining)
      // FIX: only decline this exact incoming, if still current
      if (remaining <= 0 && incomingRideRef.current?.id === incomingId) void decline(incomingId)
    }, 1000)
    return () => { active = false; clearInterval(timer.current); timer.current = null }
  }, [incoming?.id, incomingExpiresAt])
  useEffect(() => {
    if (!isOnline || ride) return
    const ch = createRealtimeChannel(`offers-${profile.id}`).on('postgres_changes', { event: '*', schema: 'public', table: 'ride_requests', filter: `driver_id=eq.${profile.id}` }, async (payload: any) => {
      if (payload.new?.status === 'pending') {
        if (incomingSoundLoop.current === null) incomingSoundLoop.current = startIncomingLoop()
        const { data } = await supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('id', payload.new.ride_id).eq('status', 'searching').single()
        if (!data) { stopIncomingSoundLoop(); return }
        const pickupLat = Number((data as any).pickup_lat)
        const pickupLng = Number((data as any).pickup_lng)
        const driverCoordinates = lastLoc.current || location
        if (pickupLat !== 0 && pickupLng !== 0 && driverCoordinates) {
          const dist = getDistanceKm(driverCoordinates[1], driverCoordinates[0], pickupLat, pickupLng)
          if (dist > pickupRef.current) { await decline(payload.new.ride_id); return }
        }
        setIncomingExpiresAt(payload.new.expires_at || null); setIncoming(data as Ride)
      } else if (payload.new?.ride_id && incomingRideRef.current?.id === payload.new.ride_id) { stopIncomingSoundLoop(); setIncomingExpiresAt(null); setIncoming(null) }
    }).subscribe(); return () => { supabase.removeChannel(ch); stopIncomingSoundLoop() }
  }, [isOnline, ride])
  useEffect(() => {
    let active = true
    void (async () => {
      const start = new Date(); start.setHours(0,0,0,0)
      const { data } = await supabase.from('rides').select('fare').eq('driver_id', profile.id).eq('status', 'completed').gte('completed_at', start.toISOString())
      if (!active || !data) return
      setTodayTrips(data.length); setTodayEarnings(data.reduce((s, r: any) => s + Number(r.fare || 0), 0))
    })()
    return () => { active = false }
  }, [profile.id, ride])
  const pct = ((pickupDistance - MIN_KM) / (MAX_KM - MIN_KM)) * 100
  const navigationMetrics = ride && route && location ? getRemainingRouteMetrics(route, location, Number((route as any).durationMin ?? (route as any).duration / 60)) : null
  const routeRemaining = normalizeRideStatus(ride?.status) === 'in_progress' ? navigationMetrics : null
  const initials = (profile.full_name || 'N').split(' ').map(w=>w[0]).join('').slice(0,2).toUpperCase()
  const showAvatar = avatarUrl && !avatarError
  const arrivalDistanceMeters = ride && location ? getDistanceKm(location[1], location[0], Number(ride.pickup_lat), Number(ride.pickup_lng)) * 1000 : null
  const steps = (route?.steps || []) as any[]
  const currentStep = steps[Math.min(activeStepIndex, Math.max(steps.length - 1, 0))]
  const instruction = currentStep?.maneuver?.instruction || currentStep?.instruction || 'Continue to destination'
  const turnArrow = getTurnArrow(currentStep)
  const turnLoc = currentStep?.maneuver?.location as [number, number] | undefined
  const distanceToTurn = location && turnLoc ? getDistanceKm(location[1], location[0], turnLoc[1], turnLoc[0]) * 1000 : null
  const distanceLabel = distanceToTurn != null ? formatTurnDistance(distanceToTurn) : ''
  useEffect(() => {
    if (!location || !steps.length) return
    let best = activeStepIndex
    for (let i = activeStepIndex; i < steps.length; i++) {
      const loc = steps[i]?.maneuver?.location as [number, number] | undefined
      if (!loc) continue
      const d = getDistanceKm(location[1], location[0], loc[1], loc[0]) * 1000
      if (d < 40) best = Math.min(i + 1, steps.length - 1)
      else break
    }
    if (best !== activeStepIndex) setActiveStepIndex(best)
  }, [location, route])
  useEffect(() => {
    if (!voiceOn || !ride || !steps.length) return
    const spoken = `${instruction}|${distanceLabel}`
    if (lastSpokenRef.current === spoken) return
    lastSpokenRef.current = spoken
    try { window.speechSynthesis?.cancel(); const u = new SpeechSynthesisUtterance(distanceLabel ? `${distanceLabel}, ${instruction}` : instruction); u.rate = 1.05; window.speechSynthesis?.speak(u) } catch {}
  }, [instruction, distanceLabel, voiceOn, ride])
  const PickupDistanceCard = (
    <div style={{ background: isDark ? '#111a2a' : '#ffffff', borderRadius: 20, padding: 18, color: THEME_TEXT, border: `1px solid ${THEME_BORDER}` }}>
      <div style={{ fontWeight: 700, fontSize: 15 }}>Maximum pickup distance</div>
      <div style={{ color: THEME_SUB, fontSize: 12, marginTop: 8 }}>Requests in range appear for manual Accept or Decline.</div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 20, marginTop: 14 }}>
        <button onClick={() => pickupDistance > MIN_KM && void savePickupDistance(pickupDistance - 1)} disabled={pickupDistance <= MIN_KM} style={{ width: 48, height: 48, borderRadius: '50%', border: 0, background: isDark ? '#1a2332' : '#F0F0F5', color: THEME_TEXT, fontSize: 24, cursor: 'pointer', opacity: pickupDistance <= MIN_KM ? 0.4 : 1 }}>—</button>
        <div style={{ textAlign: 'center', minWidth: 60 }}><div style={{ fontSize: 42, fontWeight: 800 }}>{pickupDistance}</div><div style={{ color: THEME_SUB, fontSize: 12 }}>km</div></div>
        <button onClick={() => pickupDistance < MAX_KM && void savePickupDistance(pickupDistance + 1)} disabled={pickupDistance >= MAX_KM} style={{ width: 48, height: 48, borderRadius: '50%', border: 0, background: isDark ? '#1a2332' : '#F0F0F5', color: THEME_TEXT, fontSize: 24, cursor: 'pointer', opacity: pickupDistance >= MAX_KM ? 0.4 : 1 }}>+</button>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', marginTop: 12 }}>
        <span style={{ color: BLUE, fontWeight: 700, fontSize: 12 }}>{MIN_KM} min</span>
        <div style={{ flex: 1, margin: '0 12px', height: 4, background: isDark ? '#29364a' : '#E4E7EC', borderRadius: 999 }}><div style={{ width: `${pct}%`, height: 4, background: BLUE, borderRadius: 999 }} /></div>
        <span style={{ color: THEME_SUB, fontWeight: 700, fontSize: 12 }}>{MAX_KM} max</span>
      </div>
      {savingDistance && <div style={{ fontSize: 11, color: BLUE, marginTop: 6, textAlign: 'center' }}>Saving...</div>}
    </div>
  )
  return (
    <div style={{ height: '100dvh', position: 'relative', overflow: 'hidden', background: THEME_BG }}>
      <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handlePhoto} />
      <div style={{ position: 'absolute', top: 56, left: 0, right: 0, bottom: 0 }}>
        <DriverTomTomMap center={location} driverLocation={location || undefined} accuracy={gpsAccuracy} route={route} followDriver={Boolean(ride)} routeColor="#2563eb" routeDashed={normalizeRideStatus(ride?.status) === 'accepted'} theme={theme} />
        {ride && <div role="status" style={{ position: 'absolute', top: 12, left: 12, right: 68, zIndex: 4, padding: '12px 14px', borderRadius: 16, background: '#2563eb', color: 'white', boxShadow: '0 4px 16px #0004', display: 'flex', gap: 12, alignItems: 'center' }}>
          <div style={{ width: 42, height: 42, flex: 'none', borderRadius: 12, background: 'rgba(255,255,255,0.2)', display: 'grid', placeItems: 'center', fontSize: 26 }}>{turnArrow}</div>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 800, fontSize: 15, lineHeight: 1.25 }}>{distanceLabel ? `${distanceLabel} — ` : ''}{instruction}</div>
            <div style={{ color: '#DCE9FF', fontSize: 12, marginTop: 4 }}>Navigating to {normalizeRideStatus(ride.status) === 'in_progress' ? 'Drop-off' : 'Pickup'}{navigationMetrics ? ` • ${navigationMetrics.distanceKm.toFixed(1)}km • ${Math.max(1, Math.ceil(navigationMetrics.durationMin))} mins` : ''}</div>
          </div>
          <button onClick={() => setVoiceOn(v => !v)} style={{ marginLeft: 'auto', width: 36, height: 36, flex: 'none', border: 0, borderRadius: 10, background: 'rgba(255,255,255,0.2)', color: 'white', fontSize: 16 }}>{voiceOn ? '🔊' : '🔇'}</button>
        </div>}
      </div>
      <header style={{ position: 'relative', zIndex: 300, display: 'flex', gap: 10, padding: 12, background: THEME_BG, borderBottom: `1px solid ${THEME_BORDER}`, alignItems: 'center' }}>
        <button onClick={() => setShowMenu(true)} style={{ width: 44, height: 44, borderRadius: '50%', border: `1px solid ${THEME_BORDER}`, background: isDark ? '#1e293b' : '#fff', display: 'grid', placeItems: 'center', fontSize: 20, fontWeight: 800, color: THEME_TEXT, cursor: 'pointer', flexShrink: 0 }}>☰</button>
        <button onClick={() => go('/driver/bundle')} style={{ flex: 1, borderRadius: 16, padding: '10px 12px', border: `1px solid ${isDark ? '#334155' : '#DBEAFE'}`, background: isDark ? '#1e293b' : '#EFF6FF', cursor: 'pointer', textAlign: 'left' }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: THEME_TEXT }}>📍 {selectedZones.length ? allZones.find(z => z.id === selectedZones[0])?.name || 'Evaton' : 'Evaton, Sebokeng'}</div>
          <div style={{ fontSize: 11, fontWeight: 700, color: BLUE, marginTop: 2 }}>{bundleCredits ?? 0} trips left • {bundleCount} bundles • {CATEGORIES.find(c => c.id === selectedRideType)?.name || 'Buddy Plus'}</div>
        </button>
        <button onClick={() => setTheme(isDark ? 'light' : 'dark')} style={{ width: 44, height: 44, borderRadius: '50%', border: `1px solid ${THEME_BORDER}`, background: isDark ? '#1e293b' : '#fff', display: 'grid', placeItems: 'center', fontSize: 18, cursor: 'pointer', flexShrink: 0 }}>{isDark ? '☀️' : '🌙'}</button>
      </header>
      {needsFix && (
        <div onClick={() => setShowFix(true)} style={{ position: 'relative', zIndex: 250, margin: '8px 12px 0', padding: '10px 14px', borderRadius: 999, background: isDark ? '#7F1D1D' : '#FEF3F2', color: isDark ? '#FECACA' : '#B42318', fontSize: 12, fontWeight: 700, border: `1px solid ${isDark ? '#991B1B' : '#FECACA'}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}>
          <span>⚠️ Fix: {missingLabels.join(', ')}</span>
          <span style={{ background: BLUE, color: '#fff', padding: '4px 10px', borderRadius: 999, fontSize: 11 }}>FIX →</span>
        </div>
      )}
      <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, zIndex: 60 }}>
        <BottomSheet snapPoint={sheetSnap} onSnapChange={setSheetSnap} theme={theme}>
          {!ride ? (
            <div style={{ padding: '0 4px 12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div style={{ width: 10, height: 10, borderRadius: '50%', background: isOnline ? '#12B76A' : '#98A2B3', boxShadow: isOnline ? '0 0 0 4px #12B76A33' : 'none' }} />
                  <span style={{ fontSize: 14, fontWeight: 800, color: THEME_TEXT }}>{isOnline ? 'You are ONLINE • Searching...' : 'You are offline'}</span>
                </div>
                <span style={{ fontSize: 11, fontWeight: 800, color: THEME_SUB }}>{todayTrips} trips today</span>
              </div>
              <div style={{ background: isDark ? '#111a2a' : '#F8FAFC', border: `1px solid ${THEME_BORDER}`, borderRadius: 16, padding: 12, marginBottom: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div><div style={{ fontSize: 11, color: THEME_SUB, fontWeight: 700 }}>Today earnings</div><div style={{ fontSize: 22, fontWeight: 800, color: THEME_TEXT }}>R{todayEarnings.toFixed(0)}</div></div>
                  <div style={{ textAlign: 'right' }}><div style={{ fontSize: 11, color: THEME_SUB, fontWeight: 700 }}>Goal: R{DAILY_GOAL}</div><div style={{ fontSize: 13, fontWeight: 800, color: BLUE }}>{Math.min(100, Math.round(todayEarnings / DAILY_GOAL * 100))}%</div></div>
                </div>
                <div style={{ height: 6, background: isDark ? '#29364a' : '#E4E7EC', borderRadius: 999, marginTop: 8, overflow: 'hidden' }}><div style={{ width: `${Math.min(100, todayEarnings / DAILY_GOAL * 100)}%`, height: 6, background: BLUE, borderRadius: 999 }} /></div>
                <div style={{ fontSize: 11, color: THEME_SUB, marginTop: 6 }}>{todayEarnings >= DAILY_GOAL ? '🎉 Goal reached! Keep going!' : `R${Math.max(0, DAILY_GOAL - todayEarnings).toFixed(0)} left to reach your goal`}</div>
              </div>
              <button onClick={() => { if (!isOnline && bundleCredits === 0 && driverApproved) go('/driver/bundle'); else void toggleOnline() }} disabled={!isOnline && (Boolean(ratingRide) || bundleLoading || !driverApproved || bundleCredits === null || (bundleCredits > 0 && !hasGpsFix))} style={{ width: '100%', minHeight: 56, padding: 16, borderRadius: 100, background: isOnline ? '#EF4444' : BLUE, color: 'white', border: 0, fontWeight: 800, fontSize: 16, cursor: 'pointer', boxShadow: isOnline ? '0 4px 12px rgba(239,68,68,.3)' : '0 4px 12px rgba(0,102,255,.3)' }}>
                {isOnline ? 'GO OFFLINE' : 'GO ONLINE'}
              </button>
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button onClick={() => go('/driver/bundle')} style={{ flex: 1, padding: 12, borderRadius: 14, border: `1px solid ${THEME_BORDER}`, background: isDark ? '#1e293b' : '#fff', color: THEME_TEXT, fontWeight: 800, fontSize: 12, cursor: 'pointer' }}>📦 Buy Trips</button>
                <button onClick={() => go('/driver/earnings')} style={{ flex: 1, padding: 12, borderRadius: 14, border: `1px solid ${THEME_BORDER}`, background: isDark ? '#1e293b' : '#fff', color: THEME_TEXT, fontWeight: 800, fontSize: 12, cursor: 'pointer' }}>💰 Earnings</button>
                <button onClick={() => go('/driver/trips')} style={{ flex: 1, padding: 12, borderRadius: 14, border: `1px solid ${THEME_BORDER}`, background: isDark ? '#1e293b' : '#fff', color: THEME_TEXT, fontWeight: 800, fontSize: 12, cursor: 'pointer' }}>🚕 My Trips</button>
              </div>
              {!hasGpsFix && (
                <div role="status" style={{ marginTop: 10, textAlign: 'center', color: THEME_SUB, fontSize: 12 }}>
                  {gpsError || (!window.isSecureContext ? 'Location requires a secure (HTTPS) connection.' : '')}
                  {window.isSecureContext && 'geolocation' in navigator && (<button onClick={requestLocation} style={{ display: 'block', margin: '8px auto 0', padding: '9px 16px', border: 0, borderRadius: 999, background: BLUE, color: 'white', fontWeight: 800, cursor: 'pointer' }}>Enable Location</button>)}
                </div>
              )}
            </div>
          ) : (
            <div style={{ padding: '0 4px 12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><h3 style={{ margin: 0, fontSize: 20, fontWeight: 800, color: THEME_TEXT }}>R{ride.fare}</h3><span style={{ background: isDark ? '#fff' : '#101828', color: isDark ? '#000' : '#fff', padding: '4px 10px', borderRadius: 99, fontSize: 11, fontWeight: 700 }}>CASH • CARD</span></div>
              <p style={{ fontSize: 13, color: THEME_SUB, margin: '8px 0' }}>{ride.pickup_address} → {ride.dropoff_address}</p>
              {routeRemaining && <p style={{ fontSize: 13, color: BLUE, fontWeight: 800, margin: '0 0 8px' }}>About {routeRemaining.distanceKm.toFixed(1)} km • {Math.max(1, Math.ceil(routeRemaining.durationMin))} min remaining</p>}
              {normalizeRideStatus(ride.status) === 'accepted' && (
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button type="button" disabled={cancellingRide} onClick={() => setShowCancelReasonSheet(true)} style={{ padding: '12px 14px', border: '1px solid #FECACA', borderRadius: 12, background: isDark ? '#451a1a' : '#FEF2F2', color: '#B42318', fontWeight: 800, opacity: cancellingRide ? 0.6 : 1 }}>Cancel Trip</button>
                </div>
              )}
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button onClick={() => setShowChat(true)} aria-label="Chat with passenger" style={{ padding: 12, borderRadius: 100, background: isDark ? '#1e293b' : '#F2F4F7', border: `1px solid ${THEME_BORDER}`, width: 48, height: 48 }}>💬</button>
                <button onClick={() => void handleTripAction()} disabled={normalizeRideStatus(ride.status) === 'accepted' && (arrivalDistanceMeters === null || arrivalDistanceMeters > 50)} style={{ flex: 1, minHeight: 48, padding: 14, borderRadius: 100, background: normalizeRideStatus(ride.status) === 'accepted' && (arrivalDistanceMeters === null || arrivalDistanceMeters > 50) ? '#98A2B3' : BLUE, color: 'white', border: 0, fontWeight: 800, fontSize: 15 }}>
                  {normalizeRideStatus(ride.status) === 'accepted' ? 'Arrived' : normalizeRideStatus(ride.status) === 'arrived' ? 'Start ride' : normalizeRideStatus(ride.status) === 'in_progress' ? 'Complete ride' : 'Ride update unavailable'}
                </button>
              </div>
              {normalizeRideStatus(ride.status) === 'arrived' && <button type="button" onClick={() => setShowCancelReasonSheet(true)} disabled={cancellingRide} style={{ width: '100%', minHeight: 44, marginTop: 10, border: '1px solid #FECACA', borderRadius: 12, background: isDark ? '#451a1a' : '#FEF2F2', color: '#B42318', fontWeight: 800, opacity: cancellingRide ? 0.6 : 1 }}>{cancellingRide ? 'Cancelling…' : 'Cancel Trip'}</button>}
            </div>
          )}
        </BottomSheet>
      </div>
      {incoming && <IncomingRideSheet ride={incoming} countdown={countdown} onAccept={accept} onDecline={decline} />}
      {toast && <div role="alert" style={{ position: 'fixed', left: 16, right: 16, bottom: 'calc(20px + env(safe-area-inset-bottom))', zIndex: 11000, padding: 14, borderRadius: 12, background: '#B42318', color: '#fff', fontWeight: 700, textAlign: 'center', boxShadow: '0 4px 16px #0003' }}>{toast}</div>}
      <DriverCancelReasonSheet open={showCancelReasonSheet} busy={cancellingRide} onClose={() => setShowCancelReasonSheet(false)} onSelect={reason => void cancelActiveRide(reason)} />
      {ratingRide && (
        <div role="dialog" aria-modal="true" aria-labelledby="passenger-rating-title" style={{ position: 'fixed', inset: 0, zIndex: 10000, display: 'grid', placeItems: 'center', padding: 'calc(16px + env(safe-area-inset-top)) 16px calc(16px + env(safe-area-inset-bottom))', background: 'rgba(0,0,0,.68)' }}>
          <section style={{ width: '100%', maxWidth: 420, padding: 20, borderRadius: 20, background: isDark ? '#111a2a' : 'white', color: THEME_TEXT, boxShadow: '0 16px 48px #0005' }}>
            <h2 id="passenger-rating-title" style={{ margin: '0 0 8px' }}>Rate your passenger</h2>
            <p style={{ margin: '0 0 12px', color: THEME_SUB }}>Ride completed • R{ratingRide.fare}</p>
            <p style={{ margin: '0 0 12px', color: THEME_SUB }}>{passengerName}</p>
            {ratingAvailability === 'checking' && <p role="status" style={{ color: THEME_SUB }}>Checking your rating…</p>}
            {ratingAvailability === 'error' && <p role="alert" style={{ color: '#B42318' }}>{ratingCheckError}</p>}
            {ratingAvailability === 'already_rated' && <p role="status" style={{ color: THEME_SUB }}>You already rated this trip.</p>}
            {ratingAvailability === 'available' && <>
              <div style={{ display: 'flex', justifyContent: 'center', gap: 4, margin: '12px 0' }}>
                {[1, 2, 3, 4, 5].map(stars => (<button key={stars} onClick={() => setPassengerRating(stars)} aria-label={`${stars} stars`} style={{ minWidth: 44, minHeight: 44, fontSize: 34, color: passengerRating >= stars ? '#F59E0B' : THEME_SUB, background: 'transparent', border: 0 }}>{passengerRating >= stars ? '★' : '☆'}</button>))}
              </div>
              <textarea value={passengerComment} onChange={event => setPassengerComment(event.target.value)} placeholder={passengerRating > 0 && passengerRating < 4 ? 'Comment required for ratings below 4 stars' : 'Comment (optional)'} style={{ width: '100%', minHeight: 80, boxSizing: 'border-box', padding: 12, borderRadius: 12, background: isDark ? '#0b1120' : '#F2F4F7', color: THEME_TEXT, border: `1px solid ${THEME_BORDER}` }} />
              <button onClick={() => void submitPassengerRating()} disabled={ratingBusy || passengerRating === 0 || (passengerRating < 4 && !passengerComment.trim())} style={{ width: '100%', minHeight: 48, marginTop: 12, border: 0, borderRadius: 12, background: ratingBusy || passengerRating === 0 || (passengerRating < 4 && !passengerComment.trim()) ? '#98A2B3' : BLUE, color: 'white', fontWeight: 800 }}>{ratingBusy ? 'Submitting…' : passengerRating === 0 ? 'Select Stars' : passengerRating < 4 && !passengerComment.trim() ? 'Add a comment' : 'Submit rating'}</button>
            </>}
            <button type="button" onClick={() => void closeDriverRating()} disabled={ratingClosing} style={{ width: '100%', minHeight: 46, marginTop: 12, border: 0, borderRadius: 12, background: BLUE, color: 'white', fontWeight: 800, opacity: ratingClosing ? 0.6 : 1 }}>{ratingClosing ? 'Closing…' : 'Back to Home'}</button>
          </section>
        </div>
      )}
      {showMenu && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 7000, display: 'flex' }}>
          <div style={{ width: '88%', maxWidth: 360, height: '100%', background: isDark ? '#0f172a' : '#F0F6FF', overflowY: 'auto', boxShadow: '8px 0 30px rgba(0,0,0,0.3)' }}>
            <div style={{ background: isDark ? '#1e293b' : '#fff', padding: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: `1px solid ${THEME_BORDER}`, position: 'sticky', top: 0, zIndex: 2 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span style={{ width: 32, height: 32, background: BLUE, color: '#fff', borderRadius: 8, display: 'grid', placeItems: 'center', fontWeight: 800 }}>B</span><span style={{ fontWeight: 800, color: THEME_TEXT }}>BuddyRide Driver</span></div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button onClick={() => setTheme(isDark ? 'light' : 'dark')} title={isDark ? 'Day mode' : 'Night mode'} style={{ width: 36, height: 36, borderRadius: '50%', border: `1px solid ${THEME_BORDER}`, background: isDark ? '#334155' : '#F2F4F7', color: THEME_TEXT, cursor: 'pointer', display: 'grid', placeItems: 'center', fontSize: 16 }}>{isDark ? '☀️' : '🌙'}</button>
                <button onClick={() => setShowMenu(false)} style={{ width: 36, height: 36, borderRadius: '50%', border: 0, background: isDark ? '#334155' : '#F2F4F7', color: THEME_TEXT, fontWeight: 800, cursor: 'pointer' }}>✕</button>
              </div>
            </div>
            <div style={{ margin: 14, background: isDark ? '#1e293b' : '#fff', borderRadius: 20, padding: 16, border: `1px solid ${THEME_BORDER}` }}>
              <div style={{ display: 'flex', gap: 12 }}>
                <div style={{ width: 60, height: 60, borderRadius: '50%', background: '#DBEAFE', border: `2px solid ${BLUE}`, display: 'grid', placeItems: 'center', fontSize: 20, fontWeight: 800, color: BLUE, overflow: 'hidden', flexShrink: 0 }}>
                  {showAvatar ? (<img src={avatarUrl!} alt="profile" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} onError={() => setAvatarError(true)} />) : (<span>{initials}</span>)}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 800, color: THEME_TEXT, fontSize: 15, lineHeight: 1.2 }}>{profile.full_name || 'Driver'}</div>
                  <span style={{ fontSize: 10, background: '#EFF6FF', color: BLUE, padding: '2px 8px', borderRadius: 999, fontWeight: 800, border: `1px solid ${BLUE}33` }}>🛡️ Inside App</span>
                  <button onClick={() => fileRef.current?.click()} style={{ display: 'block', fontSize: 12, color: BLUE, fontWeight: 700, marginTop: 4, border: 0, background: 'transparent', cursor: 'pointer', padding: 0 }}>{uploadingPhoto ? 'Uploading...' : 'Change profile photo'}</button>
                </div>
              </div>
              <div style={{ fontSize: 12, color: THEME_SUB, marginTop: 10, fontWeight: 600 }}>{(profile as any).phone || profile.phone || ''} • {vMake} {vModel} {vReg ? `• ${vReg}` : ''}</div>
            </div>
            <div style={{ padding: '0 14px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 10, fontWeight: 800, color: THEME_SUB, textTransform: 'uppercase', letterSpacing: 1, marginTop: 4, padding: '0 4px' }}>Quick Actions</div>
              {[
                { label: 'My Documents', sub: `Manage your documents`, icon: '📄', action: () => { setShowMenu(false); setTimeout(()=>setShowDocs(true), 100) } },
                { label: 'My Profile', sub: 'Vehicle, zones', icon: '👤', action: () => { setShowMenu(false); setShowFix(true) } },
                { label: 'Earnings', sub: 'Your payouts', icon: '💳', action: () => go('/driver/earnings') },
                { label: 'My Trips', sub: 'History', icon: '🚕', action: () => go('/driver/trips') },
                { label: 'My Bundles', sub: `${bundleCredits ?? 0} trips left`, icon: '📦', action: () => go('/driver/bundle') },
              ].map(m => (
                <button key={m.label} onClick={m.action} style={{ width: '100%', background: isDark ? '#1e293b' : '#fff', borderRadius: 16, padding: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', border: `1px solid ${THEME_BORDER}`, cursor: 'pointer', textAlign: 'left' }}>
                  <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}><span style={{ width: 36, height: 36, background: m.label === 'My Documents' ? '#EFF6FF' : '#DBEAFE', borderRadius: '50%', display: 'grid', placeItems: 'center', fontSize: 16 }}>{m.icon}</span><span><div style={{ fontWeight: 700, color: THEME_TEXT, fontSize: 13 }}>{m.label}</div><div style={{ fontSize: 10, color: THEME_SUB }}>{m.sub}</div></span></span>
                  <span style={{ color: BLUE, fontWeight: 800 }}>›</span>
                </button>
              ))}
              {PickupDistanceCard}
              <button onClick={() => setTheme(isDark ? 'light' : 'dark')} style={{ width: '100%', background: isDark ? '#1e293b' : '#fff', borderRadius: 16, padding: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', border: `1px solid ${THEME_BORDER}`, cursor: 'pointer' }}>
                <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}><span style={{ width: 36, height: 36, background: '#FEF3C7', borderRadius: '50%', display: 'grid', placeItems: 'center', fontSize: 16 }}>{isDark ? '☀️' : '🌙'}</span><span style={{ textAlign: 'left' }}><div style={{ fontWeight: 700, color: THEME_TEXT, fontSize: 13 }}>{isDark ? 'Day Mode' : 'Night Mode'}</div><div style={{ fontSize: 10, color: THEME_SUB }}>{isDark ? 'Switch to light' : 'Switch to dark'}</div></span></span>
                <span style={{ color: BLUE, fontWeight: 800 }}>{isDark ? '☀️' : '🌙'}</span>
              </button>
              <button onClick={() => { if (confirm('Log out?')) { setShowMenu(false); supabase.auth.signOut() } }} style={{ width: '100%', background: isDark ? '#1e293b' : '#fff', color: '#EF4444', borderRadius: 16, padding: 14, border: `1px solid ${isDark ? '#7F1D1D' : '#FECACA'}`, fontWeight: 800, cursor: 'pointer', marginTop: 6 }}>Log out</button>
            </div>
          </div>
          <div style={{ flex: 1, background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(2px)' }} onClick={() => setShowMenu(false)} />
        </div>
      )}
      {showDocs && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 8000, background: THEME_BG, overflowY: 'auto' }}>
          <div style={{ position: 'sticky', top: 0, background: THEME_BG, padding: '12px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: `1px solid ${THEME_BORDER}`, zIndex: 2 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <button onClick={() => setShowDocs(false)} style={{ width: 36, height: 36, borderRadius: '50%', border: `1px solid ${THEME_BORDER}`, background: isDark ? '#1e293b' : '#fff', color: THEME_TEXT, fontWeight: 800, cursor: 'pointer' }}>‹</button>
              <span style={{ fontWeight: 800, color: THEME_TEXT }}>My Documents</span>
            </div>
            <span style={{ fontSize: 11, padding: '4px 10px', borderRadius: 999, fontWeight: 800, background: totalVerified === totalCount ? '#ECFDF3' : '#FFFAEB', color: totalVerified === totalCount ? '#12B76A' : '#F79009' }}>{totalVerified}/{totalCount} verified</span>
          </div>
          <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12, paddingBottom: 40 }}>
            <div style={{ background: isDark ? '#111a2a' : '#fff', borderRadius: 20, padding: 14, border: `1px solid ${THEME_BORDER}` }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                <span style={{ fontWeight: 800, fontSize: 13, color: THEME_TEXT }}>✅ Step 1 - Identity</span>
                <span style={{ fontSize: 11, padding: '3px 8px', borderRadius: 999, fontWeight: 800, background: identityDoneCount === IDENTITY_DOCS.length ? '#ECFDF3' : '#EFF6FF', color: identityDoneCount === IDENTITY_DOCS.length ? '#12B76A' : BLUE }}>{identityDoneCount}/{IDENTITY_DOCS.length}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {IDENTITY_DOCS.map(doc => {
                  const status = getDocStatus(doc.id)
                  return (
                    <div key={doc.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px', background: status === 'verified' ? '#ECFDF3' : isDark ? '#0b1120' : '#F8FAFC', borderRadius: 12, border: `1px solid ${status === 'verified' ? '#ABEFC6' : THEME_BORDER}` }}>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><span>{getDocIcon(doc.id)}</span><div><div style={{ fontWeight: 700, fontSize: 13, color: THEME_TEXT }}>{doc.label}</div><div style={{ fontSize: 11, color: status === 'verified' ? '#12B76A' : status === 'pending' ? '#F79009' : '#EF4444', fontWeight: 700 }}>{status === 'verified' ? '✓ Verified' : status === 'pending' ? '⏳ Pending' : '✕ Missing'}</div></div></div>
                      <div>
                        <input type="file" accept="image/*,.pdf" ref={el => { docInputRefs.current[doc.id] = el }} style={{ display: 'none' }} onChange={e => { const f = e.target.files?.[0]; if (f) uploadDoc(doc.id, f) }} />
                        <button onClick={() => docInputRefs.current[doc.id]?.click()} disabled={uploadingDoc === doc.id} style={{ padding: '6px 12px', borderRadius: 999, border: 0, background: status === 'missing' ? BLUE : '#EFF6FF', color: status === 'missing' ? '#fff' : BLUE, fontWeight: 800, fontSize: 12 }}>{uploadingDoc === doc.id ? '...' : status === 'missing' ? 'Upload' : 'Update'}</button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
            <div style={{ background: isDark ? '#111a2a' : '#fff', borderRadius: 20, padding: 14, border: `2px solid ${BLUE}30` }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                <span style={{ fontWeight: 800, fontSize: 13, color: THEME_TEXT }}>🚀 Step 2 - Vehicle & Safety</span>
                <span style={{ fontSize: 11, padding: '3px 8px', borderRadius: 999, fontWeight: 800, background: restDoneCount === REST_DOCS.length ? '#ECFDF3' : '#FFFAEB', color: restDoneCount === REST_DOCS.length ? '#12B76A' : '#F79009' }}>{restDoneCount}/{REST_DOCS.length}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {REST_DOCS.map(doc => {
                  const status = getDocStatus(doc.id)
                  return (
                    <div key={doc.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px', background: status === 'verified' ? '#ECFDF3' : isDark ? '#0b1120' : '#F8FAFC', borderRadius: 12, border: `1px solid ${status === 'verified' ? '#ABEFC6' : THEME_BORDER}` }}>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flex: 1 }}><span>{getDocIcon(doc.id)}</span><div style={{ flex: 1 }}><div style={{ fontWeight: 700, fontSize: 13, color: THEME_TEXT }}>{doc.label}</div><div style={{ fontSize: 11, color: status === 'verified' ? '#12B76A' : status === 'pending' ? '#F79009' : '#EF4444', fontWeight: 700 }}>{status === 'verified' ? '✓ Verified' : status === 'pending' ? '⏳ Pending review' : '✕ Missing'}</div></div></div>
                      <div style={{ marginLeft: 8 }}>
                        <input type="file" accept="image/*,.pdf" ref={el => { docInputRefs.current[doc.id] = el }} style={{ display: 'none' }} onChange={e => { const f = e.target.files?.[0]; if (f) uploadDoc(doc.id, f) }} />
                        <button onClick={() => docInputRefs.current[doc.id]?.click()} disabled={uploadingDoc === doc.id} style={{ padding: '6px 12px', borderRadius: 999, border: 0, background: status === 'missing' ? BLUE : isDark ? '#1e293b' : '#EFF6FF', color: status === 'missing' ? '#fff' : BLUE, fontWeight: 800, fontSize: 12 }}>{uploadingDoc === doc.id ? '...' : status === 'missing' ? 'Upload' : 'Update'}</button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      )}
      {showChat && ride && (<div style={{position:'fixed',inset:0,zIndex:5000,background: THEME_BG}}><button onClick={() => setShowChat(false)} style={{position:'absolute',top:12,right:12,zIndex:5001,padding:'8px 12px',borderRadius:999,border:`1px solid ${THEME_BORDER}`,background: THEME_BG,color: THEME_TEXT,fontWeight:800}}>✕ Close</button><RideChat rideId={ride.id} myId={profile.id} /></div>)}
      {showFix && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 6000, background: 'rgba(0,0,0,0.5)', display: 'grid', placeItems: 'end center' }}>
          <div style={{ width: '100%', maxWidth: 480, background: THEME_BG, borderRadius: '20px 20px 0 0', padding: 20, maxHeight: '85dvh', overflowY: 'auto', color: THEME_TEXT, border: `1px solid ${THEME_BORDER}` }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><h3 style={{ margin: 0, fontWeight: 800 }}>Complete to Go Online</h3><button onClick={() => setShowFix(false)} style={{ border: 0, background: isDark ? '#1e293b' : '#F2F4F7', borderRadius: 999, padding: '6px 12px', fontWeight: 800, color: THEME_TEXT }}>✕</button></div>
            <div style={{ fontWeight: 800, margin: '12px 0 6px', fontSize: 13 }}>📍 Service Area</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {allZones.map(z => { const on = selectedZones.includes(z.id); return <button key={z.id} onClick={() => setSelectedZones(s => on ? s.filter(x => x!==z.id) : [...s, z.id])} style={{ padding: '10px 14px', borderRadius: 999, border: on ? `2px solid ${BLUE}` : `1px solid ${THEME_BORDER}`, background: on ? (isDark ? '#1e293b' : '#EFF6FF') : THEME_BG, color: on ? BLUE : THEME_TEXT, fontWeight: 800 }}>{on ? '✓ ' : ''}{z.name}</button> })}
              {!allZones.length && <p style={{ color: THEME_SUB }}>No active service areas are configured. Contact BuddyRide support.</p>}
            </div>
            <div style={{ fontWeight: 800, margin: '16px 0 6px', fontSize: 13 }}>🚙 Ride Type</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {CATEGORIES.map(t => { const on = selectedRideType === t.id; return <button key={t.id} onClick={() => setSelectedRideType(t.id)} style={{ padding: '12px 14px', borderRadius: 12, border: on ? `2px solid ${BLUE}` : `1px solid ${THEME_BORDER}`, background: on ? (isDark ? '#1e293b' : '#EFF6FF') : THEME_BG, color: on ? BLUE : THEME_TEXT, fontWeight: 800, textAlign: 'left' }}>{on ? '✓ ' : ''}{t.name} • {t.seats}<div style={{ fontSize: 11, fontWeight: 400, color: THEME_SUB }}>{t.desc}</div></button> })}
            </div>
            <div style={{ fontWeight: 800, margin: '16px 0 6px', fontSize: 13 }}>🚗 Vehicle Details</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <input value={vMake} onChange={e => setVMake(e.target.value)} placeholder="Vehicle Make" style={{ padding: 12, borderRadius: 12, border: `1px solid ${THEME_BORDER}`, background: THEME_BG, color: THEME_TEXT }} />
              <input value={vModel} onChange={e => setVModel(e.target.value)} placeholder="Vehicle Model" style={{ padding: 12, borderRadius: 12, border: `1px solid ${THEME_BORDER}`, background: THEME_BG, color: THEME_TEXT }} />
              <input value={vColour} onChange={e => setVColour(e.target.value)} placeholder="Colour" style={{ padding: 12, borderRadius: 12, border: `1px solid ${THEME_BORDER}`, background: THEME_BG, color: THEME_TEXT }} />
              <input value={vReg} onChange={e => setVReg(e.target.value)} placeholder="Registration" style={{ padding: 12, borderRadius: 12, border: `1px solid ${THEME_BORDER}`, background: THEME_BG, color: THEME_TEXT }} />
              <input value={vYear} onChange={e => setVYear(e.target.value)} placeholder="Year" style={{ padding: 12, borderRadius: 12, border: `1px solid ${THEME_BORDER}`, background: THEME_BG, color: THEME_TEXT }} />
            </div>
            <button onClick={() => void saveFix()} disabled={savingFix} style={{ width: '100%', minHeight: 48, marginTop: 16, border: 0, borderRadius: 12, background: BLUE, color: 'white', fontWeight: 800 }}>{savingFix ? 'Saving...' : 'Save'}</button>
          </div>
        </div>
      )}
    </div>
  )
}