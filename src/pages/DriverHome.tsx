import { useState, useRef, useEffect } from 'react'
import { BottomSheet } from '../components/BottomSheet'
import { DriverMapboxMap } from '../components/DriverMapboxMap'
import { DriverMenu } from '../components/DriverMenu'
import { RideChat } from '../components/RideChat'
import { getTomTomRoute as getRoute } from '../lib/tomtom'
import { createRealtimeChannel } from '../lib/realtime'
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
import { startIncomingLoop } from '../lib/sounds'
import { getRemainingRouteMetrics, parseRouteCoordinates } from '../lib/routePolyline'
import { useTripFlow } from '../hooks/useTripFlow'

const EXPIRE = 25
const BLUE = '#0066FF'
const CATEGORIES = [
  { id: 'buddy_lite', name: 'Buddy Lite', seats: '2 seats', desc: 'Small car • Cheapest • Base 20 / R6 per km' },
  { id: 'buddy_plus', name: 'Buddy Plus', seats: '3 seats', desc: 'Standard • Most rides • Base 25 / R8 per km' },
  { id: 'buddy_max', name: 'Buddy Max', seats: '7 seats', desc: 'XL • Groups & luggage • Base 40 / R12 per km' },
]
const MIN_KM = 2
const MAX_KM = 50

function toLngLat(c: any): [number, number] | null {
  if (!c || !Array.isArray(c) || c.length < 2) return null
  const a = Number(c[0]), b = Number(c[1])
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null
  if (a > 0 && a < 40 && b < 0 && b > -40) return [a, b]
  if (a < 0 && a > -40 && b > 0 && b < 40) return [b, a]
  return [a, b]
}
const normCoordsList = (list: any[]): [number, number][] => (list || []).map(toLngLat).filter((x): x is [number, number] => !!x)
const ALL_DOCS = REQUIRED_DOCS.map(d => ({ id: normalizeDocType(d.type), label: d.label, rawType: d.type, expiryRequired: (d as any).expiryRequired || false, helper: (d as any).helper || '' }))
const IDENTITY_TYPES = new Set(['profile_photo','selfie','sa_id','drivers_license'].map(normalizeDocType))
const IDENTITY_DOCS = ALL_DOCS.filter(d => IDENTITY_TYPES.has(d.id))
const REST_DOCS = ALL_DOCS.filter(d => !IDENTITY_TYPES.has(d.id))
const normalizeStatus = (raw: string) => {
  const s = String(raw || '').toLowerCase().trim()
  if (['approved','verified','approve','accepted','approved_to_drive','verified_approved'].includes(s)) return 'verified'
  if (['pending','uploaded','submitted','under_review','review'].includes(s)) return 'pending'
  if (['rejected','declined','invalid'].includes(s)) return 'rejected'
  return 'missing'
}
const normalizeRideStatus = (raw: any) => String(raw || '').toLowerCase().trim().replace(/[\s-]+/g, '_')
function getDocIcon(id: string) {
  if (id.includes('photo')) return '👤'
  if (id === 'selfie') return '🤳'
  if (id.includes('vehicle')) return '🚗'
  if (id.includes('prdp') || id.includes('pdp')) return '🎫'
  if (id === 'drivers_license' || id === 'sa_id') return '🪪'
  if (id.includes('criminal') || id.includes('police')) return '👮'
  if (id.includes('inspection') || id.includes('safety')) return '✅'
  return '📄'
}
function getDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371, dLat = (lat2-lat1)*Math.PI/180, dLon = (lon2-lon1)*Math.PI/180
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLon/2)**2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a))
}
const driverRouteCache = new Map<string, { at: number, data: any }>()
async function getCachedRoute(from: [number,number], to: [number,number]) {
  const key = `${from[0].toFixed(4)},${from[1].toFixed(4)}->${to[0].toFixed(4)},${to[1].toFixed(4)}`
  const hit = driverRouteCache.get(key)
  if (hit && Date.now() - hit.at < 600000) return hit.data
  const data = await getRoute(from, to)
  if ((data as any)?.fallback) return data
  driverRouteCache.set(key, { at: Date.now(), data })
  if (driverRouteCache.size > 100) driverRouteCache.delete(driverRouteCache.keys().next().value as string)
  return data
}
function toDriverRouteFeature(r: any) {
  if (!r) return undefined
  const coords = normCoordsList(parseRouteCoordinates(r))
  if (coords.length < 2) return undefined
  const distanceKm = r.distanceKm ?? (typeof r.distance === 'number' ? r.distance/1000 : undefined)
  const durationMin = r.durationMin ?? (typeof r.duration === 'number' ? r.duration/60 : undefined)
  return { type:'Feature', properties:{}, geometry:{ type:'LineString', coordinates:coords }, distanceKm, durationMin, distance:r.distance ?? (distanceKm ? distanceKm*1000 : undefined), duration:r.duration ?? (durationMin ? durationMin*60 : undefined), steps:r.steps || [] }
}
function makeStraightRoute(from: [number,number], to: [number,number]) {
  const f = toLngLat(from)!, t = toLngLat(to)!
  const distanceKm = getDistanceKm(f[1], f[0], t[1], t[0])
  return toDriverRouteFeature({ geometry:{ type:'LineString', coordinates:[f,t] }, distanceKm, durationMin:distanceKm/30*60, steps:[] })
}
function getTurnArrow(step: any): string {
  const t = `${step?.maneuver?.maneuver || ''} ${step?.maneuver?.instruction || ''} ${step?.instruction || ''}`.toLowerCase()
  if (t.includes('u-turn') || t.includes('uturn')) return '↩'
  if (t.includes('sharp left')) return '↰'
  if (t.includes('sharp right')) return '↱'
  if (t.includes('slight left') || t.includes('keep left')) return '↖'
  if (t.includes('slight right') || t.includes('keep right')) return '↗'
  if (t.includes('left')) return '←'
  if (t.includes('right')) return '→'
  if (t.includes('roundabout')) return '↻'
  if (t.includes('arrive') || t.includes('destination')) return '🏁'
  return '↑'
}
const formatTurnDistance = (m: number) => !Number.isFinite(m) || m <= 0 ? '' : m < 100 ? `In ${Math.round(m/10)*10}m` : m < 1000 ? `In ${Math.round(m/50)*50}m` : `In ${(m/1000).toFixed(1)}km`
const DRIVER_ROUTE_STATUSES = ['driver_assigned','accepted','driver_arriving','arrived','in_progress','picked_up','en_route','on_trip','driving_to_destination']

export function DriverHome({ profile }: { profile: Profile }) {
  const [ride, setRide] = useState<Ride | null>(null)
  const [incoming, setIncoming] = useState<Ride | null>(null)
  const [incomingExpiresAt, setIncomingExpiresAt] = useState<string | null>(null)
  const incomingRideRef = useRef<Ride | null>(null); incomingRideRef.current = incoming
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
  const [showEarnings, setShowEarnings] = useState(false)
  const [showTrips, setShowTrips] = useState(false)
  const [showDocs, setShowDocs] = useState(false)
  const [sheetSnap, setSheetSnap] = useState<25|50|80|90>(25)
  const [allZones, setAllZones] = useState<{id:string,name:string}[]>([])
  const [selectedZones, setSelectedZones] = useState<string[]>([])
  const [selectedRideType, setSelectedRideType] = useState('buddy_lite')
  const [savingFix, setSavingFix] = useState(false)
  const [vMake, setVMake] = useState(''); const [vModel, setVModel] = useState('')
  const [vColour, setVColour] = useState(''); const [vReg, setVReg] = useState(''); const [vYear, setVYear] = useState('')
  const [pickupDistance, setPickupDistance] = useState(MAX_KM)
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
  const [passengerRating, setPassengerRating] = useState(5)
  const [passengerComment, setPassengerComment] = useState('')
  const [ratingBusy, setRatingBusy] = useState(false)
  const [ratingClosing, setRatingClosing] = useState(false)
  const [passengerName, setPassengerName] = useState('Passenger')
  const [ratingAvailability, setRatingAvailability] = useState<'idle'|'checking'|'available'|'already_rated'|'error'>('idle')
  const [ratingCheckError, setRatingCheckError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const docInputRefs = useRef<Record<string, HTMLInputElement | null>>({})
  const pickupRef = useRef(MAX_KM); pickupRef.current = pickupDistance
  const { theme, setTheme, isDark } = useGlobalTheme()
  const THEME_BG = isDark ? '#0b1120' : '#f5f5f7'
  const THEME_BORDER = isDark ? '#29364a' : 'rgba(0,0,0,0.08)'
  const THEME_TEXT = isDark ? '#f8fafc' : '#111827'
  const THEME_SUB = isDark ? '#aeb9cb' : '#6b7280'
  const { bundleCredits, reloadBundle, loading: bundleLoading } = useBundle(profile.id)
  const { missingFields, missingLabels, vehicleOk, reloadVehicle, vehicle } = useVehicleCheck(profile.id) as any
  useDocsCheck(profile.id)
  // FIX 1: bearing + speedKmh
  const { location: gpsLoc, bearing, speedKmh, lastLoc, accuracy: gpsAccuracy, gpsError, requestLocation } = useDriverLocation(profile.id, isOnline, !!ride)
  const rawLocation = gpsLoc && gpsLoc[0] !== 0 && gpsLoc[1] !== 0 ? gpsLoc : lastLoc.current
  const location = rawLocation ? toLngLat(rawLocation) : null
  const locationRef = useRef<[number,number] | null>(null)
  useEffect(() => { locationRef.current = location }, [location?.[0], location?.[1]])
  const driverApproved = profile.role === 'driver' && profile.is_verified === true && ['approved','verified','active','verified_driver'].includes(String(profile.verification_status || '').toLowerCase()) && profile.is_banned !== true
  const hasGpsFix = Boolean(location && location[0] !== 0 && location[1] !== 0 && (gpsAccuracy === null || gpsAccuracy <= 100))
  const [activeStepIndex, setActiveStepIndex] = useState(0)
  const [voiceOn, setVoiceOn] = useState(true)
  const lastSpokenRef = useRef(''); const lastVoiceAtRef = useRef(0); const lastVoiceBucketRef = useRef(-1)
  const ratingOpenedRef = useRef<string | null>(null)
  const routeRequestRef = useRef(0)

  function notifyError(message: string) {
    setToast(message)
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 4500)
  }
  function stopIncomingSoundLoop() { if (incomingSoundLoop.current !== null) { window.clearInterval(incomingSoundLoop.current); incomingSoundLoop.current = null } }
  async function cancelActiveRide(reason: DriverCancellationReason) {
    if (!ride || cancellingRide) return
    setCancellingRide(true)
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser()
      if (authError) throw authError
      if (!user) throw new Error('Your session has expired. Please log in again.')
      const { data, error } = await supabase.from('rides').update({ status:'cancelled', cancelled_by:'driver', cancelled_at:new Date().toISOString(), cancelled_reason:reason, cancellation_fee:0 }).eq('id', ride.id).eq('driver_id', user.id).select('id,status').maybeSingle()
      if (error) throw error
      if (!data || data.status !== 'cancelled') throw new Error('Ride could not be cancelled.')
      setShowCancelReasonSheet(false); setRide(null); setRoute(undefined); setShowChat(false); setActiveStepIndex(0)
    } catch (e) { notifyError(`Could not cancel: ${e instanceof Error ? e.message : String(e)}`) } finally { setCancellingRide(false) }
  }
  async function openDriverRating(completedRide: Ride) {
    if (!['completed','rated'].includes(normalizeRideStatus(completedRide.status)) || (completedRide as any).rated) return
    if (ratingOpenedRef.current === completedRide.id) return
    ratingOpenedRef.current = completedRide.id
    setRatingRide(completedRide); setPassengerRating(5); setPassengerComment(''); setRatingAvailability('checking'); setRatingCheckError('')
    const { data: identity } = await supabase.rpc('get_ride_passenger_identity', { p_ride_id: completedRide.id })
    setPassengerName(identity?.[0]?.full_name?.trim() || completedRide.passenger_name?.trim() || identity?.[0]?.email || 'Passenger')
    try {
      const { data: { user }, error } = await supabase.auth.getUser()
      if (error) throw error
      if (!user) throw new Error('Session expired.')
      const [{ data: rating }, { data: legacy }] = await Promise.all([
        supabase.from('ratings').select('id').eq('ride_id', completedRide.id).eq('from_user_id', user.id).eq('role','driver_rates_passenger').maybeSingle(),
        supabase.from('ride_ratings').select('id,driver_rating').eq('ride_id', completedRide.id).eq('driver_id', user.id).maybeSingle(),
      ])
      setRatingAvailability(rating || legacy?.driver_rating != null ? 'already_rated' : 'available')
    } catch (e) { setRatingCheckError(e instanceof Error ? e.message : String(e)); setRatingAvailability('error') }
  }
  useEffect(() => () => { if (toastTimer.current !== null) window.clearTimeout(toastTimer.current) }, [])
  const go = (path: string) => { setShowMenu(false); setTimeout(() => { window.history.pushState(null,'',path); window.dispatchEvent(new PopStateEvent('popstate')) }, 80) }
  const trip = useTripFlow({
    profileId: profile.id, location, lastLoc,
    onRide: (r: Ride | null) => { setRide(r); if (r) { setIsOnline(false); setIncoming(null); setIncomingExpiresAt(null); setActiveStepIndex(0); setCountdown(EXPIRE) } else { setRoute(undefined); setShowChat(false); setIsOnline(false); setActiveStepIndex(0) } },
    onIncomingClear: () => { setIncoming(null); setIncomingExpiresAt(null); setCountdown(EXPIRE) },
    onReloadBundle: reloadBundle, onOpenRating: openDriverRating, notify: notifyError, go,
    stopSound: stopIncomingSoundLoop, clearTimer: () => { clearInterval(timer.current); timer.current = null },
  })
  async function handlePhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; if (!file) return
    if (!confirm('Change profile photo? Your account will go back to pending review.')) { e.target.value=''; return }
    setUploadingPhoto(true)
    try {
      const processed = file.type.startsWith('image/') ? await compressImageFile(file) : file
      const path = `${profile.id}/avatar-${Date.now()}.jpg`
      const { error } = await supabase.storage.from('profile-photos').upload(path, processed, { upsert:false, contentType:processed.type })
      if (error) throw error
      const { data } = supabase.storage.from('profile-photos').getPublicUrl(path)
      const url = `${data.publicUrl}?t=${Date.now()}`
      const { error: pe } = await supabase.from('profiles').update({ avatar_url:url, verification_status:'pending_verification', is_verified:false } as any).eq('id', profile.id)
      if (pe) throw pe
      setAvatarError(false); setAvatarUrl(url)
      alert('Photo uploaded. Pending Admin re-review.')
    } catch (err:any) { alert('Photo failed: ' + err.message) } finally { setUploadingPhoto(false); e.target.value='' }
  }
  async function uploadDoc(type: string, file: File) {
    setUploadingDoc(type)
    try {
      const path = `${profile.id}/${type}-${Date.now()}.${file.type === 'application/pdf' ? 'pdf' : 'jpg'}`
      const { error } = await supabase.storage.from('driver-documents').upload(path, file, { upsert:false })
      if (error) throw error
      const ref = `driver-documents:${path}`
      const existing = docsList.find((d:any) => normalizeDocType(d.doc_type || d.document_type) === type)
      const q = existing
        ? supabase.from('driver_documents').update({ file_url:ref, document_url:ref, status:'pending', updated_at:new Date().toISOString() }).eq('id', existing.id)
        : supabase.from('driver_documents').insert({ driver_id:profile.id, doc_type:type, document_type:type, file_url:ref, document_url:ref, status:'pending' })
      const { error: qe } = await q; if (qe) throw qe
      const { data } = await supabase.from('driver_documents').select('*').eq('driver_id', profile.id)
      if (data) setDocsList(data)
    } catch (e:any) { alert('Upload failed: ' + e.message) } finally { setUploadingDoc(null) }
  }
  async function savePickupDistance(n: number) {
    const clamped = Math.min(MAX_KM, Math.max(MIN_KM, n)); setSavingDistance(true)
    try {
      const { error } = await supabase.from('profiles').update({ search_radius_km:clamped } as any).eq('id', profile.id)
      if (error) throw error; setPickupDistance(clamped)
    } catch (e) { notifyError(`Could not save: ${e instanceof Error ? e.message : String(e)}`) } finally { setSavingDistance(false) }
  }
  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const [vr, zr, pr, dr] = await Promise.all([
          supabase.from('driver_vehicles').select('*').eq('driver_id', profile.id).maybeSingle(),
          supabase.from('service_zones').select('id,name').order('name'),
          supabase.from('profiles').select('*').eq('id', profile.id).maybeSingle(),
          supabase.from('driver_documents').select('*').eq('driver_id', profile.id),
        ])
        const failed = [vr,zr,pr,dr].find(r => r.error); if (failed?.error) throw failed.error
        if (!active) return
        const v:any = vr.data, zones:any = zr.data, p:any = pr.data
        if (zones) setAllZones(zones); if (dr.data) setDocsList(dr.data)
        if (p?.avatar_url) { setAvatarUrl(p.avatar_url); setAvatarError(false) }
        const d = Number(p?.search_radius_km ?? MAX_KM); if (d >= MIN_KM && d <= MAX_KM) setPickupDistance(d)
        const rawZones = (Array.isArray(v?.service_zones) ? v.service_zones : Array.isArray(p?.service_zones) ? p.service_zones : [])
        if (rawZones.length && zones) setSelectedZones(rawZones.map((z:string) => zones.find((zz:any) => zz.id===z || zz.name===z)?.id || z))
        else if (rawZones.length) setSelectedZones(rawZones)
        const rt = v?.ride_type || p?.ride_type
        const found = CATEGORIES.find(c => c.id===rt || c.name===rt); if (found) setSelectedRideType(found.id)
        const m:any = { ...(p||{}), ...(v||{}), ...(vehicle||{}) }
        if (m.vehicle_make || m.make_model) setVMake(m.vehicle_make || String(m.make_model).split(' ')[0])
        if (m.vehicle_model) setVModel(m.vehicle_model)
        if (m.vehicle_color || m.vehicle_colour || m.colour) setVColour(m.vehicle_color || m.vehicle_colour || m.colour)
        if (m.vehicle_registration || m.registration) setVReg(m.vehicle_registration || m.registration)
        if (m.vehicle_year || m.year) setVYear(String(m.vehicle_year || m.year))
      } catch (e) { if (active) notifyError(`Could not load driver details: ${e instanceof Error ? e.message : String(e)}`) }
    })()
    return () => { active = false }
  }, [profile.id, vehicle])

  const hasZones = selectedZones.length > 0
  const needsFix = (missingFields || []).length > 0
  const getDocStatus = (id: string) => { const f = docsList.find((d:any) => normalizeDocType(d.doc_type || d.document_type) === id); return f ? normalizeStatus(f.status) : 'missing' }
  const identityDoneCount = IDENTITY_DOCS.filter(d => getDocStatus(d.id) !== 'missing').length
  const restDoneCount = REST_DOCS.filter(d => getDocStatus(d.id) !== 'missing').length
  const totalVerified = ALL_DOCS.filter(d => getDocStatus(d.id) === 'verified').length
  const totalCount = ALL_DOCS.length
  const docsOk = identityDoneCount + restDoneCount === totalCount
  const verified = totalVerified === totalCount

  async function saveFix() {
    if (!hasZones) return alert('Pick at least 1 Service Area')
    if (!vMake || !vModel || !vReg) return alert('Fill Vehicle Make, Model, Registration')
    setSavingFix(true)
    try {
      const payload:any = { driver_id:profile.id, service_zones:selectedZones, ride_type:selectedRideType, vehicle_make:vMake, vehicle_model:vModel, vehicle_color:vColour, vehicle_colour:vColour, vehicle_registration:vReg, vehicle_year:vYear ? Number(vYear) : null, make_model:`${vMake} ${vModel}`.trim(), colour:vColour, registration:vReg, year:vYear ? Number(vYear) : null, updated_at:new Date().toISOString() }
      const { data: existing } = await supabase.from('driver_vehicles').select('driver_id').eq('driver_id', profile.id).maybeSingle()
      const { error } = existing ? await supabase.from('driver_vehicles').update(payload).eq('driver_id', profile.id) : await supabase.from('driver_vehicles').insert(payload)
      if (error) throw error
      await supabase.from('profiles').update({ service_zones:selectedZones, ride_type:selectedRideType, vehicle_make:vMake, vehicle_model:vModel, vehicle_color:vColour, vehicle_registration:vReg } as any).eq('id', profile.id)
      if (reloadVehicle) await reloadVehicle()
      setShowFix(false)
      if ((bundleCredits ?? 0) <= 0) go('/driver/bundle')
    } catch (e:any) { alert(e.message || 'Could not save') } finally { setSavingFix(false) }
  }
  async function safeUpsertDriverStatus(payload:any) {
    const { error } = await supabase.from('driver_status').upsert(payload, { onConflict:'driver_id' })
    return !error
  }
  async function toggleOnline() {
    try {
      if (!isOnline && ratingRide) return notifyError('Submit passenger rating first.')
      if (!isOnline) {
        if (!driverApproved) return notifyError('Waiting for admin approval.')
        if ((bundleCredits ?? 0) <= 0) return go('/driver/bundle')
        if (!hasGpsFix || !location) return notifyError('Waiting for valid GPS.')
        if (needsFix || !docsOk || !verified) { notifyError('Complete documents first.'); setShowMenu(true); setTimeout(() => setShowDocs(true), 200); return }
      }
      const next = !isOnline
      const coords = location || lastLoc.current
      if (!coords) throw new Error('GPS required.')
      const norm = toLngLat(coords)!
      if (!await safeUpsertDriverStatus({ driver_id:profile.id, lat:norm[1], lng:norm[0], is_online:next, updated_at:new Date().toISOString() })) throw new Error('Could not save availability.')
      setIsOnline(next)
    } catch (e) { notifyError(`Could not update availability: ${e instanceof Error ? e.message : String(e)}`) }
  }
  useEffect(() => {
    if (!isOnline) return
    const id = window.setInterval(async () => {
      const coords = locationRef.current || lastLoc.current; if (!coords) return
      const norm = toLngLat(coords)!
      await supabase.from('driver_status').upsert({ driver_id:profile.id, lat:norm[1], lng:norm[0], is_online:true, updated_at:new Date().toISOString() }, { onConflict:'driver_id' })
    }, 10000)
    return () => window.clearInterval(id)
  }, [isOnline, profile.id])

  async function submitPassengerRating() {
    if (!ratingRide || ratingAvailability !== 'available') return
    if (passengerRating < 4 && !passengerComment.trim()) return notifyError('Add a comment.')
    setRatingBusy(true)
    try {
      const { error } = await supabase.rpc('submit_ride_rating', { p_ride_id:ratingRide.id, p_rating:passengerRating, p_comment:passengerComment.trim() || null })
      if (error) throw error
      ratingOpenedRef.current = null; setRatingRide(null); setPassengerRating(5); setPassengerComment('')
    } catch (e) { notifyError(`Rating failed: ${e instanceof Error ? e.message : String(e)}`) } finally { setRatingBusy(false) }
  }
  async function closeDriverRating() {
    if (!ratingRide || ratingClosing) return
    setRatingClosing(true)
    try {
      const { error } = await supabase.from('rides').update({ status:'closed' }).eq('id', ratingRide.id).eq('driver_id', profile.id)
      if (error) throw error
      ratingOpenedRef.current = null; setRatingRide(null); setRatingAvailability('idle')
    } catch (e) { notifyError(`Could not close: ${e instanceof Error ? e.message : String(e)}`) } finally { setRatingClosing(false) }
  }
  useEffect(() => {
    let active = true
    void (async () => {
      const { data: activeRide } = await supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('driver_id', profile.id).in('status',['accepted','arrived','in_progress']).order('created_at',{ascending:false}).limit(1).maybeSingle()
      if (!active) return
      if (activeRide) { setRide(activeRide as Ride); setIsOnline(false); return }
      const { data: done } = await supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('driver_id', profile.id).in('status',['completed','rated']).eq('rated',false).order('completed_at',{ascending:false}).limit(1).maybeSingle()
      if (active && done && (done as any).driver_rating == null) void openDriverRating(done as Ride)
    })()
    return () => { active = false }
  }, [profile.id])
  useEffect(() => {
    if (!ride) return
    const ch = createRealtimeChannel(`driver-ride-${ride.id}`).on('postgres_changes',{event:'UPDATE',schema:'public',table:'rides',filter:`id=eq.${ride.id}`}, payload => {
      const u = payload.new as Ride, st = normalizeRideStatus(u.status)
      if (st === 'completed') { void openDriverRating(u); setRide(null); setRoute(undefined); setShowChat(false); setIsOnline(false); void reloadBundle() }
      else if (st === 'cancelled') { setRide(null); setRoute(undefined); setShowChat(false); notifyError('Ride cancelled.') }
      else setRide(u)
    }).subscribe()
    return () => { void supabase.removeChannel(ch) }
  }, [ride?.id])
  useEffect(() => { setActiveStepIndex(0) }, [ride?.id, ride?.status, route?.geometry?.coordinates?.length])

  useEffect(() => {
    if (!ride || !DRIVER_ROUTE_STATUSES.includes(normalizeRideStatus(ride.status))) { setRoute(undefined); return }
    const status = normalizeRideStatus(ride.status)
    const toDrop = ['in_progress','picked_up','en_route','on_trip','driving_to_destination'].includes(status)
    const destination: [number,number] = toDrop ? [Number(ride.dropoff_lng), Number(ride.dropoff_lat)] : [Number(ride.pickup_lng), Number(ride.pickup_lat)]
    if (!destination.every(Number.isFinite)) { setRoute(undefined); return }
    let active = true, refreshing = false, hasRoute = false, lastOrigin: [number,number] | null = null
    const refresh = async () => {
      if (refreshing) return
      const origin = locationRef.current || lastLoc.current ? toLngLat((locationRef.current || lastLoc.current)!) : null
      if (!origin) { if (!hasRoute) setRoute(makeStraightRoute([Number(ride.pickup_lng),Number(ride.pickup_lat)], [Number(ride.dropoff_lng),Number(ride.dropoff_lat)])); return }
      if (lastOrigin && hasRoute && getDistanceKm(lastOrigin[1],lastOrigin[0],origin[1],origin[0])*1000 < 150) return
      refreshing = true
      const req = ++routeRequestRef.current
      const fallback = makeStraightRoute(origin, destination)
      if (!hasRoute) setRoute(fallback)
      try {
        const raw = await getCachedRoute(origin, destination)
        if (!active || req !== routeRequestRef.current) return
        const next = toDriverRouteFeature(raw); if (!next) throw new Error('No route')
        lastOrigin = origin; setRoute(next); hasRoute = true
      } catch { if (active && req === routeRequestRef.current) { lastOrigin = origin; setRoute(fallback); hasRoute = true } }
      finally { refreshing = false }
    }
    void refresh()
    const id = window.setInterval(() => void refresh(), 45000)
    return () => { active = false; window.clearInterval(id) }
  }, [ride?.id, ride?.status, location?.[0], location?.[1]])

  useEffect(() => {
    if (!incoming) return
    const expiry = Date.parse(incomingExpiresAt || '') || Date.now() + EXPIRE*1000
    const upd = () => Math.max(0, Math.ceil((expiry - Date.now())/1000))
    setCountdown(upd())
    const id = incoming.id
    timer.current = window.setInterval(() => { const r = upd(); setCountdown(r); if (r <= 0 && incomingRideRef.current?.id === id) void trip.decline(id) }, 1000)
    return () => { clearInterval(timer.current); timer.current = null }
  }, [incoming?.id, incomingExpiresAt])
  useEffect(() => {
    if (!isOnline || ride) return
    const ch = createRealtimeChannel(`offers-${profile.id}`).on('postgres_changes',{event:'*',schema:'public',table:'ride_requests',filter:`driver_id=eq.${profile.id}`}, async (payload:any) => {
      if (payload.new?.status === 'pending') {
        if (incomingSoundLoop.current === null) incomingSoundLoop.current = startIncomingLoop()
        const { data } = await supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('id', payload.new.ride_id).eq('status','searching').single()
        if (!data) { stopIncomingSoundLoop(); return }
        setIncomingExpiresAt(payload.new.expires_at || null); setIncoming(data as Ride)
      } else if (payload.new?.ride_id && incomingRideRef.current?.id === payload.new.ride_id) { stopIncomingSoundLoop(); setIncoming(null); setIncomingExpiresAt(null) }
    }).subscribe()
    return () => { supabase.removeChannel(ch); stopIncomingSoundLoop() }
  }, [isOnline, ride])
  useEffect(() => {
    let active = true
    void (async () => {
      const start = new Date(); start.setHours(0,0,0,0)
      const { data } = await supabase.from('rides').select('fare').eq('driver_id', profile.id).eq('status','completed').gte('completed_at', start.toISOString())
      if (active && data) { setTodayTrips(data.length); setTodayEarnings(data.reduce((s,r:any) => s + Number(r.fare||0), 0)) }
    })()
    return () => { active = false }
  }, [profile.id, ride])

  const pct = ((pickupDistance - MIN_KM) / (MAX_KM - MIN_KM)) * 100
  const navigationMetrics = ride && route && location ? getRemainingRouteMetrics(route, location, Number((route as any).durationMin ?? (route as any).duration/60)) : null
  const routeRemaining = normalizeRideStatus(ride?.status) === 'in_progress' ? navigationMetrics : null
  const initials = (profile.full_name || 'N').split(' ').map(w=>w[0]).join('').slice(0,2).toUpperCase()
  const showAvatar = avatarUrl && !avatarError
  const steps = (route?.steps || []) as any[]
  const currentStep = steps[Math.min(activeStepIndex, Math.max(steps.length-1,0))]
  const instruction = currentStep?.maneuver?.instruction || currentStep?.instruction || 'Continue to destination'
  const turnArrow = getTurnArrow(currentStep)
  const turnLoc = currentStep?.maneuver?.location ? toLngLat(currentStep.maneuver.location) : undefined
  const distanceToTurn = location && turnLoc ? getDistanceKm(location[1],location[0],turnLoc[1],turnLoc[0])*1000 : null
  const distanceLabel = distanceToTurn != null ? formatTurnDistance(distanceToTurn) : ''
  useEffect(() => {
    if (!location || !steps.length) return
    let best = activeStepIndex
    for (let i = activeStepIndex; i < steps.length; i++) {
      const loc = steps[i]?.maneuver?.location ? toLngLat(steps[i].maneuver.location) : null
      if (!loc) continue
      if (getDistanceKm(location[1],location[0],loc[1],loc[0])*1000 < 40) best = Math.min(i+1, steps.length-1); else break
    }
    if (best !== activeStepIndex) setActiveStepIndex(best)
  }, [location, route])
  useEffect(() => {
    if (!voiceOn || !ride || !steps.length) return
    const bucket = distanceToTurn == null ? -1 : distanceToTurn > 500 ? 500 : distanceToTurn > 200 ? 200 : distanceToTurn > 100 ? 100 : distanceToTurn > 50 ? 50 : 0
    const key = `${activeStepIndex}|${bucket}`
    if (lastSpokenRef.current === key) return
    lastSpokenRef.current = key; lastVoiceBucketRef.current = bucket; lastVoiceAtRef.current = Date.now()
    try { window.speechSynthesis?.cancel(); const u = new SpeechSynthesisUtterance(bucket > 0 ? `In ${bucket} meters, ${instruction}` : instruction); u.rate = 1.05; window.speechSynthesis?.speak(u) } catch {}
  }, [instruction, distanceToTurn, voiceOn, ride, activeStepIndex])

  const PickupDistanceCard = (
    <div style={{ background:isDark?'#111a2a':'#fff', borderRadius:20, padding:18, color:THEME_TEXT, border:`1px solid ${THEME_BORDER}` }}>
      <div style={{ fontWeight:700 }}>Maximum pickup distance</div>
      <div style={{ display:'flex', alignItems:'center', justifyContent:'center', gap:20, marginTop:14 }}>
        <button onClick={() => pickupDistance > MIN_KM && void savePickupDistance(pickupDistance-1)} style={{ width:48,height:48,borderRadius:'50%',border:0,fontSize:24 }}>—</button>
        <div style={{ textAlign:'center' }}><div style={{ fontSize:42,fontWeight:800 }}>{pickupDistance}</div><div style={{ color:THEME_SUB,fontSize:12 }}>km</div></div>
        <button onClick={() => pickupDistance < MAX_KM && void savePickupDistance(pickupDistance+1)} style={{ width:48,height:48,borderRadius:'50%',border:0,fontSize:24 }}>+</button>
      </div>
      <div style={{ height:4,background:'#E4E7EC',borderRadius:999,marginTop:12 }}><div style={{ width:`${pct}%`,height:4,background:BLUE,borderRadius:999 }} /></div>
      {savingDistance && <div style={{ fontSize:11,color:BLUE,textAlign:'center',marginTop:6 }}>Saving...</div>}
    </div>
  )

  return (
    <div style={{ height:'100dvh', position:'relative', overflow:'hidden', background:'#fff' }}>
      <input ref={fileRef} type="file" accept="image/*" style={{ display:'none' }} onChange={handlePhoto} />
      <div style={{ position:'absolute', inset:0 }}>
        {/* FIX 2: bearing + speedKmh passed to map */}
        <DriverMapboxMap center={location} driverLocation={location || undefined} bearing={bearing} speedKmh={speedKmh} accuracy={gpsAccuracy} route={route} followDriver={Boolean(ride)} bottomOffset={ride ? 280 : 320} routeColor={BLUE} routeDashed={normalizeRideStatus(ride?.status) === 'accepted' || normalizeRideStatus(ride?.status) === 'driver_assigned'} theme={theme} />
        <div style={{ position:'absolute', top:'calc(env(safe-area-inset-top) + 12px)', left:12, right:12, zIndex:400, display:'flex', gap:10, alignItems:'center' }}>
          <button onClick={() => setShowMenu(true)} style={{ width:48,height:48,borderRadius:'50%',border:'none',background:'#fff',fontSize:20,fontWeight:800,boxShadow:'0 4px 16px rgba(0,0,0,.15)' }}>☰</button>
          <div style={{ flex:1,height:48,borderRadius:999,background:'#fff',display:'flex',alignItems:'center',justifyContent:'center',gap:8,boxShadow:'0 4px 16px rgba(0,0,0,.15)' }}>
            <span style={{ width:10,height:10,borderRadius:'50%',background:isOnline?'#12B76A':'#98A2B3' }} />
            <span style={{ fontWeight:800 }}>{isOnline ? 'Online' : 'Offline'}</span>
            <span style={{ fontSize:12,color:'#667085' }}>• {selectedZones.length ? allZones.find(z=>z.id===selectedZones[0])?.name || 'Polokwane' : 'Polokwane'}</span>
          </div>
          <button onClick={() => setShowEarnings(true)} style={{ height:48,padding:'0 14px',borderRadius:999,border:'none',background:'#111827',color:'#fff',fontWeight:800 }}>R{todayEarnings.toFixed(0)}</button>
        </div>
        {ride && <div style={{ position:'absolute', top:'calc(env(safe-area-inset-top) + 72px)', left:12, right:12, zIndex:400, padding:'12px 14px', borderRadius:16, background:'#111827', color:'#fff', display:'flex', gap:12, alignItems:'center' }}>
          <div style={{ width:42,height:42,borderRadius:12,background:'rgba(255,255,255,.15)',display:'grid',placeItems:'center',fontSize:26 }}>{turnArrow}</div>
          <div style={{ flex:1,minWidth:0 }}>
            <div style={{ fontWeight:800 }}>{distanceLabel ? `${distanceLabel} — ` : ''}{instruction}</div>
            <div style={{ color:'#CBD5E1',fontSize:12 }}>Navigating to {normalizeRideStatus(ride.status)==='in_progress'?'Drop-off':'Pickup'}{navigationMetrics ? ` • ${navigationMetrics.distanceKm.toFixed(1)}km • ${Math.max(1,Math.ceil(navigationMetrics.durationMin))} mins` : ''}</div>
          </div>
          <button onClick={() => setVoiceOn(v=>!v)} style={{ width:36,height:36,border:0,borderRadius:10,background:'rgba(255,255,255,.15)',color:'#fff' }}>{voiceOn?'🔊':'🔇'}</button>
        </div>}
        {needsFix && !ride && <div onClick={() => setShowFix(true)} style={{ position:'absolute', top:'calc(env(safe-area-inset-top) + 72px)', left:12, right:12, zIndex:390, padding:'10px 14px', borderRadius:999, background:'#FEF3F2', color:'#B42318', fontSize:12, fontWeight:700, display:'flex', justifyContent:'space-between', cursor:'pointer' }}><span>⚠️ Fix: {missingLabels.join(', ')}</span><span>FIX →</span></div>}
      </div>

      <div style={{ position:'absolute', bottom:0, left:0, right:0, zIndex:60 }}>
        <BottomSheet snapPoint={sheetSnap} onSnapChange={setSheetSnap} theme={theme}>
          {!ride ? (
            <div style={{ padding:'4px 4px 16px' }}>
              <div style={{ display:'flex', justifyContent:'space-between', marginBottom:14 }}>
                <div><div style={{ fontSize:20,fontWeight:800 }}>{isOnline ? "You're online" : "You're offline"}</div><div style={{ fontSize:13,color:'#667085' }}>{isOnline?'Waiting for requests...':'Go online to receive requests'} • {todayTrips} trips today</div></div>
                <div style={{ textAlign:'right' }}><div style={{ fontSize:11,color:'#667085',fontWeight:700 }}>Today</div><div style={{ fontSize:18,fontWeight:800 }}>R{todayEarnings.toFixed(0)}</div></div>
              </div>
              <div style={{ height:6,background:'#E4E7EC',borderRadius:999,marginBottom:14 }}><div style={{ width:`${Math.min(100,todayEarnings/DAILY_GOAL*100)}%`,height:6,background:BLUE,borderRadius:999 }} /></div>
              <div style={{ fontSize:12,color:'#667085',marginBottom:16 }}>{todayEarnings>=DAILY_GOAL?'🎉 Goal reached!':`R${Math.max(0,DAILY_GOAL-todayEarnings).toFixed(0)} left to R${DAILY_GOAL}`} • {bundleCredits ?? 0} trips left</div>
              <button onClick={() => { if (!isOnline && bundleCredits===0 && driverApproved) go('/driver/bundle'); else void toggleOnline() }} disabled={!isOnline && (Boolean(ratingRide)||bundleLoading||!driverApproved||bundleCredits===null||((bundleCredits??0)>0 && !hasGpsFix))} style={{ width:'100%',minHeight:56,borderRadius:999,background:isOnline?'#111827':BLUE,color:'#fff',border:0,fontWeight:800,fontSize:16 }}>{isOnline?'GO OFFLINE':'GO ONLINE'}</button>
              <div style={{ display:'flex',gap:8,marginTop:12 }}>
                <button onClick={() => go('/driver/bundle')} style={{ flex:1,padding:12,borderRadius:999,border:'1px solid #E4E7EC',background:'#fff',fontWeight:700 }}>📦 Buy Trips</button>
                <button onClick={() => setShowEarnings(true)} style={{ flex:1,padding:12,borderRadius:999,border:'1px solid #E4E7EC',background:'#fff',fontWeight:700 }}>💰 Earnings</button>
                <button onClick={() => setShowTrips(true)} style={{ flex:1,padding:12,borderRadius:999,border:'1px solid #E4E7EC',background:'#fff',fontWeight:700 }}>🚕 My Trips</button>
              </div>
              {!hasGpsFix && <div style={{ marginTop:10,textAlign:'center',color:THEME_SUB,fontSize:12 }}>{gpsError}<button onClick={requestLocation} style={{ display:'block',margin:'8px auto 0',padding:'9px 16px',border:0,borderRadius:999,background:BLUE,color:'#fff',fontWeight:800 }}>Enable Location</button></div>}
            </div>
          ) : (
            <div style={{ padding:'4px 4px 12px' }}>
              <div style={{ display:'flex',justifyContent:'space-between' }}>
                <div><div style={{ fontSize:28,fontWeight:800 }}>R{ride.fare}</div><div style={{ fontSize:12,color:'#667085' }}>{ride.payment_method || 'CASH'}</div></div>
                <span style={{ background:'#111827',color:'#fff',padding:'6px 12px',borderRadius:999,fontSize:11,fontWeight:700,height:'fit-content' }}>{normalizeRideStatus(ride.status).toUpperCase()}</span>
              </div>
              <div style={{ margin:'14px 0',display:'grid',gap:8 }}>
                <div>🟢 {ride.pickup_address}</div><div style={{ height:1,background:'#E4E7EC' }} /><div>🔴 {ride.dropoff_address}</div>
              </div>
              {routeRemaining && <p style={{ color:BLUE,fontWeight:800 }}>{routeRemaining.distanceKm.toFixed(1)} km • {Math.max(1,Math.ceil(routeRemaining.durationMin))} min remaining</p>}
              <div style={{ display:'flex',gap:8,marginTop:12 }}>
                <button onClick={() => setShowChat(true)} style={{ width:52,height:52,borderRadius:'50%',background:'#F2F4F7',border:'1px solid #E4E7EC',fontSize:20 }}>💬</button>
                <button onClick={() => void trip.handleTripAction(ride)} disabled={normalizeRideStatus(ride.status)==='accepted' && !trip.canArrive(ride)} style={{ flex:1,borderRadius:999,background:BLUE,color:'#fff',border:0,fontWeight:800 }}>
                  {normalizeRideStatus(ride.status)==='accepted'?'Arrived':normalizeRideStatus(ride.status)==='arrived'?'Start ride':normalizeRideStatus(ride.status)==='in_progress'?'Complete ride':'Ride update unavailable'}
                </button>
              </div>
              {(normalizeRideStatus(ride.status)==='accepted'||normalizeRideStatus(ride.status)==='arrived') && <button onClick={() => setShowCancelReasonSheet(true)} disabled={cancellingRide} style={{ width:'100%',marginTop:10,border:'none',background:'transparent',color:'#B42318',fontWeight:700 }}>{cancellingRide?'Cancelling…':'Cancel Trip'}</button>}
            </div>
          )}
        </BottomSheet>
      </div>

      {showEarnings && <div style={{ position:'fixed',inset:0,zIndex:6000,background:THEME_BG,padding:16 }}><button onClick={() => setShowEarnings(false)}>← Back</button><h2>💰 Earnings</h2><p>Today: R{todayEarnings.toFixed(0)} • {todayTrips} trips</p></div>}
      {showTrips && <div style={{ position:'fixed',inset:0,zIndex:6000,background:THEME_BG,padding:16 }}><button onClick={() => setShowTrips(false)}>← Back</button><h2>🚕 My Trips</h2><p>Today: {todayTrips} trips</p></div>}
      {incoming && <IncomingRideSheet ride={incoming} countdown={countdown} onAccept={trip.accept} onDecline={trip.decline} />}
      {toast && <div style={{ position:'fixed',left:16,right:16,bottom:20,zIndex:11000,padding:14,borderRadius:12,background:'#B42318',color:'#fff',fontWeight:700,textAlign:'center' }}>{toast}</div>}
      <DriverCancelReasonSheet open={showCancelReasonSheet} busy={cancellingRide} onClose={() => setShowCancelReasonSheet(false)} onSelect={r => void cancelActiveRide(r)} />
      {ratingRide && (
        <div style={{ position:'fixed',inset:0,zIndex:10000,display:'grid',placeItems:'center',padding:16,background:'rgba(0,0,0,.68)' }}>
          <section style={{ width:'100%',maxWidth:420,padding:20,borderRadius:20,background:isDark?'#111a2a':'#fff',color:THEME_TEXT }}>
            <h2>Rate your passenger</h2><p>{passengerName} • R{ratingRide.fare}</p>
            {ratingAvailability==='available' && <>
              <div style={{ display:'flex',justifyContent:'center',gap:4 }}>{[1,2,3,4,5].map(s => <button key={s} onClick={() => setPassengerRating(s)} style={{ fontSize:34,color:passengerRating>=s?'#F59E0B':'#999',background:'transparent',border:0 }}>{passengerRating>=s?'★':'☆'}</button>)}</div>
              <textarea value={passengerComment} onChange={e => setPassengerComment(e.target.value)} placeholder="Comment" style={{ width:'100%',minHeight:80,boxSizing:'border-box',padding:12,borderRadius:12 }} />
              <button onClick={() => void submitPassengerRating()} disabled={ratingBusy} style={{ width:'100%',minHeight:48,marginTop:12,border:0,borderRadius:12,background:BLUE,color:'#fff',fontWeight:800 }}>Submit rating</button>
            </>}
            {ratingAvailability==='already_rated' && <p>Already rated.</p>}
            {ratingAvailability==='error' && <p style={{ color:'#B42318' }}>{ratingCheckError}</p>}
            <button onClick={() => void closeDriverRating()} disabled={ratingClosing} style={{ width:'100%',minHeight:46,marginTop:12,border:0,borderRadius:12,background:BLUE,color:'#fff',fontWeight:800 }}>Back to Home</button>
          </section>
        </div>
      )}
      <DriverMenu
        profile={profile} isDark={isDark} theme={theme} THEME_BG={THEME_BG} THEME_BORDER={THEME_BORDER} THEME_TEXT={THEME_TEXT} THEME_SUB={THEME_SUB}
        showMenu={showMenu} setShowMenu={setShowMenu} showDocs={showDocs} setShowDocs={setShowDocs} showFix={showFix} setShowFix={setShowFix}
        avatarUrl={avatarUrl} showAvatar={showAvatar} avatarError={avatarError} setAvatarError={setAvatarError} initials={initials} uploadingPhoto={uploadingPhoto} fileRef={fileRef}
        vMake={vMake} vModel={vModel} vReg={vReg} setTheme={setTheme} go={go} bundleCredits={bundleCredits}
        IDENTITY_DOCS={IDENTITY_DOCS} REST_DOCS={REST_DOCS} getDocStatus={getDocStatus} getDocIcon={getDocIcon} uploadingDoc={uploadingDoc} docInputRefs={docInputRefs} uploadDoc={uploadDoc}
        identityDoneCount={identityDoneCount} restDoneCount={restDoneCount} totalVerified={totalVerified} totalCount={totalCount}
        allZones={allZones} selectedZones={selectedZones} setSelectedZones={setSelectedZones} CATEGORIES={CATEGORIES} selectedRideType={selectedRideType} setSelectedRideType={setSelectedRideType}
        vColour={vColour} setVColour={setVColour} vYear={vYear} setVYear={setVYear} setVMake={setVMake} setVModel={setVModel} setVReg={setVReg} savingFix={savingFix} saveFix={saveFix}
        PickupDistanceCard={PickupDistanceCard}
      />
      {showChat && ride && <div style={{ position:'fixed',inset:0,zIndex:5000,background:THEME_BG }}><button onClick={() => setShowChat(false)} style={{ position:'absolute',top:12,right:12,zIndex:5001 }}>✕ Close</button><RideChat rideId={ride.id} myId={profile.id} /></div>}
    </div>
  )
}