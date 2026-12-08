import { lazy, Suspense, useEffect, useState, useRef, type FormEvent } from 'react'
import { BottomSheet, type BottomSheetSnapPoint } from '../components/BottomSheet'
import { PassengerNavigationMenu } from '../components/PassengerNavigationMenu'
import { PassengerSafetyModal } from '../components/PassengerSafetyModal'
import { RideChat } from '../components/RideChat'
import { getTomTomRoute, reverseTomTom, geocodeTomTom } from '../lib/tomtom'
import { getSavedPlaces, addSavedPlace, deleteSavedPlace, type SavedPlace } from '../lib/savedPlaces'
import { useDriverLiveLocation } from '../lib/useDriverLiveLocation'
import { createRealtimeChannel } from '../lib/realtime'
import { supabase, RIDE_SELECT_COLUMNS, type Profile, type Ride } from '../lib/supabase'
import { playSound } from '../lib/sounds'
import { encodeRoutePolyline, getRemainingRouteMetrics, parseRouteCoordinates } from '../lib/routePolyline'

const BLUE = '#0066FF'
const BLUE_DARK = '#0047CC'
const BLUE_LIGHT = '#E6F0FF'
const PassengerTomTomMap = lazy(() => import('../components/PassengerTomTomMap').then(module => ({ default: module.PassengerTomTomMap })))
const TOMTOM_KEY = import.meta.env.VITE_TOMTOM_API_KEY as string
type ServiceZone = { id: string; name: string; latitude: number; longitude: number; radius_km: number }
const CATEGORIES = [
  { id: 'buddy_lite', name: 'Buddy Lite', icon: '🛺', seats: '2 seats', desc: 'Small & cheapest' },
  { id: 'buddy_plus', name: 'Buddy Plus', icon: '🚗', seats: '3 seats', desc: 'Standard - popular' },
  { id: 'buddy_max', name: 'Buddy Max', icon: '🚐', seats: '7 seats', desc: 'Family van' },
]
function normalizeCategory(raw: string | null | undefined) {
  const v = String(raw || '').toLowerCase()
  if (v === 'buddy' || v === 'economy') return 'buddy_lite'
  if (v === 'buddy_xl' || v === 'xl' || v === 'comfort') return 'buddy_max'
  if (v === 'buddy_family' || v === 'family') return 'buddy_max'
  return (['buddy_lite','buddy_plus','buddy_max'].includes(v) ? v : 'buddy_plus')
}
function errMsg(e: any) { return e?.message || e?.error_description || (typeof e === 'string' ? e : JSON.stringify(e)) }
function safeUUID() { if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID(); return `${Date.now()}-${Math.random().toString(36).slice(2)}` }
function formatDisplayName(fullName?: string | null) { if (!fullName?.trim()) return 'Passenger'; return fullName.trim().split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ') }
function firstName(fullName?: string | null) { if (!fullName?.trim()) return ''; return fullName.trim().split(/\s+/)[0].charAt(0).toUpperCase() + fullName.trim().split(/\s+/)[0].slice(1).toLowerCase() }
function cleanAddress(raw: string) {
  if (!raw) return raw
  let out = raw.replace(/,?\s*Polokwane Local Municipality/gi, '').replace(/Polokwane Local Municipality/gi, '').replace(/Local Municipality/gi, '').replace(/,?\s*Polokwane Ward \d+/gi, '').replace(/,?\s*Ward \d+/gi, '').replace(/,\s*,/g, ',').replace(/^\s*,\s*/,'').replace(/\s*,\s*$/,'').trim()
  return out
}
function haversine(a:[number,number], b:[number,number]){ const toRad=(d:number)=>d*Math.PI/180; const dLat=toRad(b[1]-a[1]); const dLng=toRad(b[0]-a[0]); const s=Math.sin(dLat/2)**2+Math.cos(toRad(a[1]))*Math.cos(toRad(b[1]))*Math.sin(dLng/2)**2; return 6371*2*Math.atan2(Math.sqrt(s),Math.sqrt(1-s)) }
async function compress(file: File | Blob): Promise<Blob> {
  try {
    if (typeof createImageBitmap === 'undefined') return file
    const bitmap = await createImageBitmap(file, { resizeWidth: 1280, resizeQuality: 'medium' } as any)
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d'); if (!ctx) { bitmap.close?.(); return file }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close?.()
    const blob: Blob | null = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.75))
    return blob && blob.size < file.size ? blob : file
  } catch { return file }
}
const PASSENGER_SAFETY_CAPTURES = [{ type: 'passenger_selfie', label: 'Selfie', facingMode: 'user' as const, action: 'Take selfie' }, { type: 'passenger_id', label: 'Photo ID', facingMode: 'environment' as const, action: 'Take photo of ID' },] as const
type PassengerSafetyCapture = typeof PASSENGER_SAFETY_CAPTURES[number]
function isValidSAID(id: string) {
  if (!/^\d{13}$/.test(id)) return false
  const yy = Number(id.slice(0, 2)); const month = Number(id.slice(2, 4)); const day = Number(id.slice(4, 6))
  const currentYear = new Date().getFullYear(); const currentYearTwoDigits = currentYear % 100
  const year = yy <= currentYearTwoDigits ? 2000 + yy : 1900 + yy
  const birthDate = new Date(year, month - 1, day)
  const validBirthDate = birthDate.getFullYear() === year && birthDate.getMonth() === month - 1 && birthDate.getDate() === day && birthDate <= new Date()
  if (!validBirthDate) return false
  let sum = 0; let doubleDigit = true
  for (let index = 11; index >= 0; index -= 1) { let digit = Number(id[index]); if (doubleDigit) { digit *= 2; if (digit > 9) digit -= 9 } sum += digit; doubleDigit = !doubleDigit }
  return (sum + Number(id[12])) % 10 === 0
}
function buildPlaceName(r: any) {
  const num = r.address?.streetNumber ? `${r.address.streetNumber} ` : ''
  const street = r.address?.streetName || r.address?.street || ''
  const free = r.address?.freeformAddress || ''
  if (num && street) return cleanAddress(`${num}${street}`)
  if (r.poi?.name) return cleanAddress(`${r.poi.name}, ${free}`)
  return cleanAddress(free)
}

// FIX 1: Typing must NOT go through geocodeTomTom() throttle - it drops keystrokes
// so "Makro" never returns. Debounce in onDropoffChange already protects quota.
async function searchPlaces(query: string, setter: any, setShow: any, bias?: [number, number] | null) {
  if (!query || query.trim().length < 2) { setter([]); setShow(false); return }
  try {
    const params = new URLSearchParams({
      key: TOMTOM_KEY, query: query.trim(), limit: '8', countrySet: 'ZA',
      ...(bias ? { lat: String(bias[1]), lon: String(bias[0]), radius: '50000' } : {}),
    })
    const res = await fetch(`https://api.tomtom.com/search/2/search/${encodeURIComponent(query.trim())}.json?${params.toString()}`)
    if (!res.ok) throw new Error(`Search ${res.status}`)
    const json = await res.json()
    const places = (json.results || []).slice(0, 8).map((r: any) => ({
      text: cleanAddress(r.poi?.name || r.address?.freeformAddress || ''),
      place_name: cleanAddress(r.address?.freeformAddress || r.poi?.name || ''),
      center: [r.position?.lon, r.position?.lat] as [number, number],
    }))
    console.log('[Search]', query, '->', places.length)
    setter(places); setShow(places.length > 0)
  } catch (e) { console.log('[Search] failed', e); setter([]); setShow(false) }
}
// FIX 1b: Estimate fallback also bypasses throttle
async function geocodeAddress(text: string): Promise<[number, number] | null> {
  if (!text?.trim()) return null
  try {
    const params = new URLSearchParams({ key: TOMTOM_KEY, query: text.trim(), limit: '1', countrySet: 'ZA' })
    const res = await fetch(`https://api.tomtom.com/search/2/search/${encodeURIComponent(text.trim())}.json?${params.toString()}`)
    if (!res.ok) return null
    const json = await res.json()
    const r = json.results?.[0]
    if (r?.position) return [r.position.lon, r.position.lat] as [number, number]
  } catch {}
  return null
}

export function PassengerHome({ profile }: { profile: Profile }) {
  const [location, setLocation] = useState<[number, number] | null>(null)
  const [mapCenter, setMapCenter] = useState<[number, number] | null>(null)
  const [pickup, setPickup] = useState(''); const [dropoff, setDropoff] = useState('')
  const [pickupCoords, setPickupCoords] = useState<[number, number] | null>(null); const [dropoffCoords, setDropoffCoords] = useState<[number, number] | null>(null)
  const [pickupSuggestions, setPickupSuggestions] = useState<any[]>([]); const [dropoffSuggestions, setDropoffSuggestions] = useState<any[]>([])
  const [showPickupSug, setShowPickupSug] = useState(false); const [showDropoffSug, setShowDropoffSug] = useState(false)
  const [route, setRoute] = useState<any>(); const [ride, setRide] = useState<Ride | null>(null)
  const [completedRide, setCompletedRide] = useState<Ride | null>(null); const [completedReceipt, setCompletedReceipt] = useState<Ride | null>(null)
  const [cancelledRide, setCancelledRide] = useState<Ride | null>(null)
  const [driverProfile, setDriverProfile] = useState<(Profile & { car_make?: string | null; license_plate?: string | null }) | null>(null)
  const { location: liveDriverLocation } = useDriverLiveLocation(ride?.driver_id || null)
  const [loading, setLoading] = useState(false); const [rideError, setRideError] = useState(''); const [distance, setDistance] = useState<number | null>(null)
  const [serviceZones, setServiceZones] = useState<ServiceZone[]>([])
  const [serviceZonesLoaded, setServiceZonesLoaded] = useState(false)
  const [serviceZoneError, setServiceZoneError] = useState('')
  const [gpsAccuracy, setGpsAccuracy] = useState<number | null>(null)
  const [duration, setDuration] = useState(5); const [price, setPrice] = useState<number | null>(null); const [showEstimate, setShowEstimate] = useState(false)
  const [selectedCat, setSelectedCat] = useState('buddy_plus'); const [fareQuote, setFareQuote] = useState<any>(null)
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<'cash' | 'card'>('cash')
  const [categories] = useState(CATEGORIES)
  const theme = 'light' as const
  const paymentMethod = ride?.payment_method || 'cash'
  const [rating, setRating] = useState(0); const [ratingComment, setRatingComment] = useState('')
  const [ratingSubmitting, setRatingSubmitting] = useState(false)
  const [ratingStatus, setRatingStatus] = useState<'idle' | 'checking' | 'available' | 'already_rated' | 'error'>('idle')
  const [ratingCheckError, setRatingCheckError] = useState('')
  const [cancellingRide, setCancellingRide] = useState(false)
  const [showCancelConfirmation, setShowCancelConfirmation] = useState(false)
  const [nearbyCars, setNearbyCars] = useState<any[]>([]); const [showChat, setShowChat] = useState(false)
  const [sheetSnap, setSheetSnap] = useState<BottomSheetSnapPoint>(25)
  const [pinTarget, setPinTarget] = useState<'pickup' | 'dropoff'>('pickup')
  const [saved, setSaved] = useState<SavedPlace[]>([])
  const [isMapMoving, setIsMapMoving] = useState(false)
  const [outOfService, setOutOfService] = useState(false); const [outOfServicePlace, setOutOfServicePlace] = useState('')
  const [searchSec, setSearchSec] = useState(0)
  const [safetyProfile, setSafetyProfile] = useState({ avatar_url: profile.avatar_url, selfie_url: profile.selfie_url ?? null, id_document_url: profile.id_document_url ?? null, id_number: profile.id_number ?? null, id_verified: profile.id_verified ?? false, is_verified: profile.is_verified ?? false, })
  const [verificationStatus, setVerificationStatus] = useState(profile.verification_status || 'not_started'); const [verificationRejectionReason, setVerificationRejectionReason] = useState(profile.verification_rejection_reason || ''); const [verificationLoaded, setVerificationLoaded] = useState(false); const [verificationError, setVerificationError] = useState(''); const [uploadToast, setUploadToast] = useState(''); const [showSafetyModal, setShowSafetyModal] = useState(false); const [safetyIdNumber, setSafetyIdNumber] = useState(''); const [verificationUploadType, setVerificationUploadType] = useState<string | null>(null); const [cameraDocument, setCameraDocument] = useState<PassengerSafetyCapture | null>(null); const [cameraError, setCameraError] = useState(''); const [cameraReady, setCameraReady] = useState(false)
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null); const cameraStreamRef = useRef<MediaStream | null>(null)
  const galleryInputRef = useRef<HTMLInputElement | null>(null); const galleryDocRef = useRef<PassengerSafetyCapture | null>(null)
  const pickupDebounce = useRef<any>(null); const dropoffDebounce = useRef<any>(null); const pickupAddressRequest = useRef(0); const dropoffAddressRequest = useRef(0); const mapAddressTimeout = useRef<ReturnType<typeof setTimeout> | null>(null); const uploadToastTimer = useRef<number | null>(null)
  const cancelledRideIdRef = useRef<string | null>(null)
  const prevStatusRef = useRef<string>('')
  const [pickupApproachRoute, setPickupApproachRoute] = useState<any>(null)
  const lastPickupRouteRequestRef = useRef<{ from: [number, number]; requestedAt: number } | null>(null)
  const dropoffRef = useRef(''); dropoffRef.current = dropoff
  const dropoffCoordsRef = useRef<[number, number] | null>(null); dropoffCoordsRef.current = dropoffCoords
  const bg = '#E6F0FF'; const bgCard = '#ffffff'; const bg2 = '#E6F0FF'; const text = '#0A2540'; const muted = '#4A6A9A'; const border = '#BFD6FF'
  const hasIdNumber = !!(safetyProfile.id_number || safetyIdNumber.trim()); const hasIdDoc = !!safetyProfile.id_document_url; const hasSelfie = !!safetyProfile.selfie_url; const hasRequiredDocs = hasSelfie && hasIdNumber && hasIdDoc
  const isVerified = verificationLoaded && hasRequiredDocs && (safetyProfile.is_verified === true || ['verified', 'approved'].includes(verificationStatus))
  const rideStatus = String(ride?.status || '').toLowerCase().replace(/[\s-]+/g, '_')
  const mapRide = ride || completedRide || completedReceipt
  const receiptRide = completedRide || completedReceipt
  const mapRideStatus = String(mapRide?.status || '').toLowerCase().replace(/[\s-]+/g, '_')
  const pickupLocation: [number, number] | undefined = mapRide ? [Number(mapRide.pickup_lng), Number(mapRide.pickup_lat)] : undefined
  const acceptedStatuses = ['accepted', 'driver_assigned', 'driver_arriving']
  const driverLng = liveDriverLocation?.coordinates?.[0]
  const driverLat = liveDriverLocation?.coordinates?.[1]
  useEffect(() => {
    if (!acceptedStatuses.includes(mapRideStatus) || !pickupLocation || !Number.isFinite(driverLng) || !Number.isFinite(driverLat) || (driverLng === 0 && driverLat === 0)) { setPickupApproachRoute(null); lastPickupRouteRequestRef.current = null; return }
    const from: [number, number] = [driverLng as number, driverLat as number]
    const previousRequest = lastPickupRouteRequestRef.current
    if (previousRequest && Date.now() - previousRequest.requestedAt < 15000 && haversine(previousRequest.from, from) < 0.05) return
    const requestedAt = Date.now(); lastPickupRouteRequestRef.current = { from, requestedAt }
    setPickupApproachRoute({ type: 'Feature', geometry: { type: 'LineString', coordinates: [from, pickupLocation] } })
    void getTomTomRoute(from, pickupLocation).then(result => { if (lastPickupRouteRequestRef.current?.requestedAt === requestedAt) setPickupApproachRoute(toRouteFeature(result)) }).catch(error => { if (lastPickupRouteRequestRef.current?.requestedAt === requestedAt) console.warn('Pickup approach route unavailable; using a direct line.', error) })
  }, [mapRideStatus, driverLng, driverLat, pickupLocation?.[0], pickupLocation?.[1]])
  function makeStraightFeature(from: [number, number], to: [number, number]) {
    if (!from || !to || !Number.isFinite(from[0]) || !Number.isFinite(from[1]) || !Number.isFinite(to[0]) || !Number.isFinite(to[1])) return undefined
    return { type: 'Feature', geometry: { type: 'LineString', coordinates: [from, to] } }
  }
  function toRouteFeature(r: any) {
    if (!r) return undefined
    if (typeof r === 'string') { try { const coords = parseRouteCoordinates(r); if (!coords || coords.length < 2) return undefined; return { type: 'Feature', geometry: { type: 'LineString', coordinates: coords } } } catch { return undefined } }
    if (r.type === 'Feature') return r
    const coords = r.geometry?.coordinates || r.coordinates || (Array.isArray(r) ? r : null)
    if (!coords || coords.length < 2) return undefined
    return { type: 'Feature', geometry: { type: 'LineString', coordinates: coords } }
  }
  const passengerMapRoute = toRouteFeature(!mapRide ? route : mapRideStatus === 'searching' ? undefined : acceptedStatuses.includes(mapRideStatus) ? pickupApproachRoute || undefined : mapRide.route_polyline || route)
    || (mapRide && mapRideStatus === 'in_progress' && pickupLocation && mapRide.dropoff_lng != null && mapRide.dropoff_lat != null ? makeStraightFeature(pickupLocation, [Number(mapRide.dropoff_lng), Number(mapRide.dropoff_lat)]) : undefined)
    || (mapRide && acceptedStatuses.includes(mapRideStatus) && pickupLocation && liveDriverLocation?.coordinates ? makeStraightFeature(liveDriverLocation.coordinates, pickupLocation) : undefined)
  const passengerMapRouteColor = acceptedStatuses.includes(mapRideStatus) ? '#7D8796' : '#2A5BD7'
  const passengerMapRouteDashed = acceptedStatuses.includes(mapRideStatus)
  const routeRemaining = rideStatus === 'in_progress' && ride?.route_polyline && liveDriverLocation ? getRemainingRouteMetrics(ride.route_polyline, liveDriverLocation.coordinates, ride.duration_seconds ? ride.duration_seconds / 60 : ride.duration_min) : null
  const pickupDistanceRemaining = acceptedStatuses.includes(rideStatus) && liveDriverLocation && pickupLocation ? haversine(liveDriverLocation.coordinates, pickupLocation) : null
  const displayPrice = price; const selectedCategoryLabel = CATEGORIES.find(c => c.id === normalizeCategory(selectedCat))?.name || 'Buddy Plus'
  function checkServiceArea(addr: string, coord?: [number,number] | null) {
    if (!serviceZonesLoaded) { setRideError('Service-area coverage is still loading. Please try again.'); return false }
    if (serviceZoneError) { setRideError(`Could not load service areas: ${serviceZoneError}`); return false }
    if (!serviceZones.length) { setRideError('No active service areas are configured. Please contact BuddyRide support.'); return false }
    const covered = coord && serviceZones.some(zone => { const center: [number, number] = [zone.longitude, zone.latitude]; return Number.isFinite(zone.latitude) && Number.isFinite(zone.longitude) && Number.isFinite(zone.radius_km) && zone.radius_km > 0 && haversine(coord, center) <= zone.radius_km })
    if (covered) return true
    setOutOfServicePlace(cleanAddress(addr)); setOutOfService(true); return false
  }
  useEffect(() => {
    let active = true
    void supabase.from('service_zones').select('id,name,latitude,longitude,radius_km').eq('is_active', true).order('name').then(({ data, error }) => {
      if (!active) return
      if (error) setServiceZoneError(error.message)
      else { const loadedZones = (data || []).map(zone => ({ id: String(zone.id), name: zone.name, latitude: zone.latitude == null ? Number.NaN : Number(zone.latitude), longitude: zone.longitude == null ? Number.NaN : Number(zone.longitude), radius_km: zone.radius_km == null ? Number.NaN : Number(zone.radius_km), })); setServiceZones(loadedZones); const firstUsableZone = loadedZones.find(zone => Number.isFinite(zone.latitude) && Number.isFinite(zone.longitude) && Number.isFinite(zone.radius_km) && zone.radius_km > 0); if (firstUsableZone) setMapCenter(current => current || [firstUsableZone.longitude, firstUsableZone.latitude]) }
      setServiceZonesLoaded(true)
    })
    return () => { active = false }
  }, [])
  useEffect(() => {
    if (rideStatus === 'searching' || rideStatus === 'finding') setSheetSnap(25)
    else if (['driver_assigned', 'accepted', 'driver_arriving'].includes(rideStatus)) setSheetSnap(50)
    else if (['arrived', 'passenger_in', 'i_have_arrived'].includes(rideStatus)) setSheetSnap(80)
    else if (['on_trip', 'driving_to_destination', 'picked_up', 'in_progress', 'en_route'].includes(rideStatus)) setSheetSnap(50)
    else if (rideStatus === 'completed') setSheetSnap(90)
    else setSheetSnap(25)
  }, [rideStatus])
  useEffect(() => { try { localStorage.setItem('buddyride-theme', 'light'); document.documentElement.setAttribute('data-theme', 'light'); document.documentElement.classList.remove('ride-app--dark'); document.documentElement.classList.add('ride-app--light'); document.body.style.background = '#E6F0FF'; document.body.style.color = '#0A2540'; } catch {} }, [])
  useEffect(() => () => { if (uploadToastTimer.current) window.clearTimeout(uploadToastTimer.current); cameraStreamRef.current?.getTracks().forEach(t => t.stop()) }, [])
  useEffect(() => { if (rideStatus !== 'searching') { setSearchSec(0); return }; const iv = setInterval(()=>setSearchSec(s=>s+1), 1000); return ()=>clearInterval(iv) }, [rideStatus])
  useEffect(() => { getSavedPlaces().then(setSaved).catch(error => setRideError(`Could not load saved locations: ${errMsg(error)}`)) }, [])
  async function saveCurrentPlace(which: 'pickup' | 'dropoff') {
    const rawAddress = which === 'pickup' ? pickup : dropoff
    const address = cleanAddress(rawAddress)
    const coords = which === 'pickup' ? pickupCoords : dropoffCoords
    if (!address.trim()) { setRideError('Enter address first'); setSheetSnap(50); return }
    let finalCoords = coords
    if (!finalCoords) finalCoords = await geocodeAddress(address)
    if (!finalCoords) { setRideError('Could not locate that address'); setSheetSnap(50); return }
    const label = window.prompt('Save as: Home, Work, Other') as 'Home' | 'Work' | 'Other' | null
    if (!label || !['Home','Work','Other'].includes(label)) return
    try { await addSavedPlace(label as any, address, finalCoords); setSaved(await getSavedPlaces()); setRideError(`${label} saved!`) } catch (e:any) { setRideError('Save failed: ' + errMsg(e)); setSheetSnap(50) }
  }
  function useSavedPlace(p: SavedPlace) { const clean = cleanAddress(p.address); setDropoff(clean); setDropoffCoords(p.coords as any); setMapCenter(p.coords as any); setPinTarget('dropoff'); setShowEstimate(false); setPrice(null) }
  useEffect(() => { let active = true; async function loadPassengerVerification() { setVerificationLoaded(false); setVerificationError(''); try { const { data: { user } } = await supabase.auth.getUser(); const effectiveId = user?.id || profile.id; const { data, error } = await supabase.from('profiles').select('avatar_url,selfie_url,id_document_url,id_number,id_verified,is_verified,id_verification_method,verification_status,verification_rejection_reason').eq('id', effectiveId).single(); if (error) throw error; if (!active) return; setSafetyProfile({ avatar_url: data.avatar_url, selfie_url: data.selfie_url, id_document_url: data.id_document_url, id_number: data.id_number, id_verified: data.id_verified, is_verified: data.is_verified }); setVerificationStatus(data.verification_status || 'not_started'); setVerificationRejectionReason(data.verification_rejection_reason || ''); setSafetyIdNumber(data.id_number || '') } catch (error) { if (!active) return; setVerificationError('Could not load safety verification: ' + errMsg(error)) } finally { if (active) setVerificationLoaded(true) } }; void loadPassengerVerification(); return () => { active = false } }, [profile.id])
  useEffect(() => { if (!cameraDocument) return; let active = true; setCameraReady(false); setCameraError(''); if (!navigator.mediaDevices?.getUserMedia) { setCameraError('Camera access is not available in this browser.'); return }; void navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: cameraDocument.facingMode } }).then(stream => { if (!active) { stream.getTracks().forEach(track => track.stop()); return }; cameraStreamRef.current = stream; setCameraReady(true); if (cameraVideoRef.current) { cameraVideoRef.current.srcObject = stream; void cameraVideoRef.current.play().catch(error => { setCameraError('Could not start the camera preview: ' + errMsg(error)) }) } }).catch(error => { if (active) setCameraError('Could not access the camera: ' + errMsg(error)) }); return () => { active = false; cameraStreamRef.current?.getTracks().forEach(track => track.stop()); cameraStreamRef.current = null } }, [cameraDocument])
  useEffect(() => () => { if (mapAddressTimeout.current) clearTimeout(mapAddressTimeout.current); if (pickupDebounce.current) clearTimeout(pickupDebounce.current); if (dropoffDebounce.current) clearTimeout(dropoffDebounce.current) }, [])
  useEffect(() => { const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString(); supabase.from('driver_status').select('*').eq('is_online', true).gt('updated_at', fiveMinAgo).then(({ data }) => { if (data) setNearbyCars(data) }); const ch = createRealtimeChannel('buddyride-cars-live').on('postgres_changes', { event: '*', schema: 'public', table: 'driver_status' }, (payload) => { const car = payload.new as any; if (!car) return; if (car.updated_at && new Date(car.updated_at).getTime() < Date.now() - 5 * 60 * 1000) { setNearbyCars(prev => prev.filter(c => c.driver_id !== car.driver_id)); return } if (car.is_online) { setNearbyCars(prev => { const exists = prev.find(c => c.driver_id === car.driver_id); return exists ? prev.map(c => c.driver_id === car.driver_id ? car : c) : [...prev, car] }) } else { setNearbyCars(prev => prev.filter(c => c.driver_id !== car.driver_id)) } }).subscribe(); return () => { supabase.removeChannel(ch) } }, [])
  useEffect(() => {
    let active = true
    if ('geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(async pos => { if (!active) return; const p: [number, number] = [pos.coords.longitude, pos.coords.latitude]; setGpsAccuracy(pos.coords.accuracy ?? null); setLocation(p); setMapCenter(p); setPickupCoords(p); try { const real = cleanAddress(await reverseTomTom(p)); if (active) setPickup(real) } catch { if (active) setPickup('Current location') } }, error => { if (active) setRideError(`Could not access your location: ${errMsg(error)}`) }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 })
    } else setRideError('Location is not available in this browser. Search for a pickup location to continue.')
    async function loadActiveRide() {
      const { data: { user } } = await supabase.auth.getUser(); const effectiveId = user?.id || profile.id
      const { data: activeRide, error: activeRideError } = await supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('passenger_id', effectiveId).in('status', ['searching', 'driver_assigned', 'accepted', 'arrived', 'picked_up', 'en_route', 'in_progress', 'on_trip', 'driving_to_destination'] as any).order('created_at', { ascending: false }).limit(1).maybeSingle()
      if (activeRideError) { if (active) setRideError('Could not restore your active ride: ' + errMsg(activeRideError)); return }
      const { data: completedRideData, error: completedRideError } = activeRide ? { data: null, error: null } as any : await supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('passenger_id', effectiveId).eq('status', 'completed').order('created_at', { ascending: false }).limit(1).maybeSingle()
      if (completedRideError) { if (active) setRideError('Could not restore your pending rating: ' + errMsg(completedRideError)); return }
      const data = activeRide || completedRideData
      if (active && data) { prevStatusRef.current = data.status; if (data.status === 'completed') handleRideCompleted(data as Ride); else { setRide(data as Ride); setSheetSnap(50) } }
    }
    void loadActiveRide(); return () => { active = false }
  }, [profile.id])
  useEffect(() => { if (!ride?.driver_id) { setDriverProfile(null); return }; let active = true; setDriverProfile(null); async function loadDriverDetails() { const [{ data: driver, error: driverError }, { data: car, error: carError }] = await Promise.all([ supabase.from('profiles').select('full_name, avatar_url, phone, phone_number, rating').eq('id', ride!.driver_id!).maybeSingle(), supabase.from('driver_vehicles').select('make_model, colour, registration, ride_type').eq('driver_id', ride!.driver_id!).maybeSingle(), ]); if (!active) return; if (driverError) console.error('Could not load driver profile:', driverError.message); if (carError) console.error('Could not load driver vehicle details:', carError.message); setDriverProfile({ id: ride!.driver_id!, role: 'driver', email: null, full_name: driver?.full_name || 'Driver', avatar_url: driver?.avatar_url ?? null, phone: driver?.phone ?? null, phone_number: driver?.phone_number ?? driver?.phone ?? null, rating: driver?.rating ?? null, car_make: (car as any)?.make_model ?? null, car_model: (car as any)?.make_model ?? null, car_color: (car as any)?.colour ?? null, license_plate: (car as any)?.registration ?? null, car_plate: (car as any)?.registration ?? null } as any) }; void loadDriverDetails(); return () => { active = false } }, [ride?.id, ride?.driver_id])
  useEffect(() => {
    if (!ride) return
    const handleUpdate = (payload: any) => {
      const newRide = payload.new as any
      if (!newRide) return
      const oldStatus = prevStatusRef.current
      const newStatus = newRide.status
      if (newStatus === 'cancelled') { playRideStatusSound('cancel'); handleRideCancelled(newRide as Ride); prevStatusRef.current = newStatus; return }
      if (newStatus === 'rated') { setCompletedReceipt(newRide as Ride); setCompletedRide(null); clearActiveRideState(); setRating(0); setRatingComment(''); setRatingStatus('already_rated'); setSheetSnap(50); prevStatusRef.current = newStatus; return }
      if (newStatus === 'completed') { prevStatusRef.current = newStatus; handleRideCompleted(newRide as Ride); return }
      if (oldStatus !== newStatus) { if (newStatus === 'accepted' || newStatus === 'driver_assigned' || newStatus === 'arrived') { playSound('incoming') } else if (['picked_up', 'in_progress', 'en_route', 'on_trip', 'driving_to_destination'].includes(newStatus as any)) { playRideStatusSound('start') } }
      prevStatusRef.current = newStatus; setRide(newRide as Ride)
    }
    const ch = createRealtimeChannel('ride-' + ride.id).on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'rides', filter: 'id=eq.' + ride.id }, handleUpdate).subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [ride?.id])
  function onPickupChange(val: string) { setFareQuote(null); setPickup(val); setPickupCoords(null); setDistance(null); setPrice(null); setShowEstimate(false); if (pickupDebounce.current) clearTimeout(pickupDebounce.current); pickupDebounce.current = setTimeout(() => searchPlaces(val, setPickupSuggestions, setShowPickupSug, location), 300) }
  function onDropoffChange(val: string) { setFareQuote(null); setDropoff(val); setDropoffCoords(null); setDistance(null); setPrice(null); setShowEstimate(false); if (dropoffDebounce.current) clearTimeout(dropoffDebounce.current); dropoffDebounce.current = setTimeout(() => searchPlaces(val, setDropoffSuggestions, setShowDropoffSug, location), 300) }
  function selectPickupSuggestion(item: any) { setFareQuote(null); const cleaned = cleanAddress(item.place_name); setPickup(cleaned); setPickupCoords([item.center[0], item.center[1]]); setMapCenter([item.center[0], item.center[1]]); setDistance(null); setPrice(null); setShowEstimate(false); setRoute(undefined); setRideError(''); setShowPickupSug(false); setPinTarget('dropoff'); setSheetSnap(50) }
  function selectDropoffSuggestion(item: any) { setFareQuote(null); const cleaned = cleanAddress(item.place_name); setDropoff(cleaned); setDropoffCoords([item.center[0], item.center[1]]); setMapCenter([item.center[0], item.center[1]]); setDistance(null); setPrice(null); setShowEstimate(false); setRoute(undefined); setRideError(''); setShowDropoffSug(false); setSheetSnap(50); if(!checkServiceArea(cleaned, [item.center[0], item.center[1]])) return }
  function onMapMove(coords: [number, number]) {
    setIsMapMoving(true)
    if (pinTarget === 'pickup') { setPickupCoords(coords); setShowPickupSug(false); if (mapAddressTimeout.current) clearTimeout(mapAddressTimeout.current); const requestId = ++pickupAddressRequest.current; mapAddressTimeout.current = setTimeout(async () => { try { const raw = await reverseTomTom(coords); const address = cleanAddress(raw); if (requestId === pickupAddressRequest.current) { setPickup(address); setIsMapMoving(false) } } catch { setIsMapMoving(false) } }, 600) as any }
    else { setDropoffCoords(coords); setShowDropoffSug(false); if (mapAddressTimeout.current) clearTimeout(mapAddressTimeout.current); const requestId = ++dropoffAddressRequest.current; mapAddressTimeout.current = setTimeout(async () => { try { const raw = await reverseTomTom(coords); const address = cleanAddress(raw); if (requestId === dropoffAddressRequest.current) { setDropoff(address); setIsMapMoving(false) } } catch { setIsMapMoving(false) } }, 600) as any }
  }
  async function ensureCoords() { let pCoords = pickupCoords; let dCoords = dropoffCoords; if (!pCoords && pickup.trim()) { pCoords = await geocodeAddress(pickup); if (pCoords) setPickupCoords(pCoords) }; if (!dCoords && dropoff.trim()) { dCoords = await geocodeAddress(dropoff); if (dCoords) setDropoffCoords(dCoords) }; if (!pCoords && /my location/i.test(pickup)) { pCoords = location; setPickupCoords(pCoords) }; if (!pCoords) { pCoords = location; setPickupCoords(pCoords) }; return { pCoords, dCoords } }
  async function calculateEstimate() {
    if (!dropoff) { setRideError('Enter a destination'); setSheetSnap(50); return }
    setLoading(true)
    try {
      const { pCoords, dCoords } = await ensureCoords()
      if (!pCoords || !dCoords) { setRideError('Choose valid locations'); return }
      if (!checkServiceArea(dropoff, dCoords) || !checkServiceArea(pickup, pCoords)) { setLoading(false); return }
      setRideError(''); setPickupCoords(pCoords); setDropoffCoords(dCoords)
      const normalizedCat = normalizeCategory(selectedCat)
      const { data: quote, error } = await supabase.functions.invoke('calculate-fare', { body: { pickup: { lng: pCoords[0], lat: pCoords[1] }, dropoff: { lng: dCoords[0], lat: dCoords[1] }, category: normalizedCat }, })
      if (error) throw new Error(error.message || 'Fare service unavailable'); if (!quote?.quote_id || !Number.isFinite(Number(quote.total_fare)) || Number(quote.total_fare) <= 0) throw new Error(quote?.error || 'Could not obtain a verified fare quote.')
      let roadRoute: Awaited<ReturnType<typeof getTomTomRoute>> | null = null
      try { roadRoute = await getTomTomRoute(pCoords, dCoords) } catch (routeError) { console.warn('TomTom route unavailable; showing the quote route.', routeError) }
      const quoteWithRoute = { ...quote, pickup: pCoords, dropoff: dCoords, category: normalizedCat, routeGeometry: roadRoute?.geometry || quote.geometry, routeDistanceMeters: roadRoute?.distance, routeDurationSeconds: roadRoute?.duration, }
      setFareQuote(quoteWithRoute); setRoute(toRouteFeature(roadRoute) || toRouteFeature(quote.geometry) || makeStraightFeature(pCoords, dCoords)); setDistance(Number(quote.distance_km)); setDuration(Number(quote.duration_min)); setPrice(Number(quote.total_fare)); setShowEstimate(true); setSheetSnap(50)
    } catch (error) { setShowEstimate(false); setFareQuote(null); setRideError('Could not calculate fare: ' + errMsg(error)) } finally { setLoading(false) }
  }
  async function useMyLocation() {
    if (!navigator.geolocation) { setRideError('Location is not available in this browser.'); return }
    navigator.geolocation.getCurrentPosition(async pos => { const p: [number, number] = [pos.coords.longitude, pos.coords.latitude]; setGpsAccuracy(pos.coords.accuracy ?? null); setFareQuote(null); setLocation(p); setMapCenter(p); setPickupCoords(p); setDistance(null); setPrice(null); setShowEstimate(false); setPinTarget('pickup'); setSheetSnap(25); try { const raw = await reverseTomTom(p); const real = cleanAddress(raw); setPickup(real); setRideError('') } catch { setPickup('Current location') } }, error => setRideError('Could not access your location: ' + errMsg(error)), { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 })
  }
  async function requestFromCurrentLocation() {
    if (loading || ride) return
    if (!navigator.geolocation) { setRideError('Location is not available in this browser.'); return }
    setLoading(true); setRideError('')
    navigator.geolocation.getCurrentPosition(async pos => {
      const p: [number, number] = [pos.coords.longitude, pos.coords.latitude]
      setGpsAccuracy(pos.coords.accuracy ?? null); setLocation(p); setMapCenter(p); setPickupCoords(p); setPinTarget('dropoff')
      try { const raw = await reverseTomTom(p); setPickup(cleanAddress(raw)) } catch { setPickup('Current location') }
      const destText = dropoffRef.current; const destCoords = dropoffCoordsRef.current
      if (destText.trim() && destCoords) { setSheetSnap(50); setTimeout(() => { setLoading(false); void requestRide() }, 400) }
      else { setLoading(false); setSheetSnap(50); setRideError(destText.trim() ? 'Tap your destination from suggestions, then tap this button again to send.' : 'Now type your destination, then tap this button again to send.'); document.querySelector<HTMLInputElement>('input[placeholder="Where to?"]')?.focus() }
    }, error => { setLoading(false); setRideError('Could not access your location: ' + errMsg(error)) }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 })
  }
  async function requestRide() { if (!verificationLoaded) { setRideError('Safety verification is still loading. Please try again.'); return }; if (!pickup.trim() || !dropoff.trim()) { setRideError('Choose a pickup and destination.'); setSheetSnap(50); return }; const { data: { user } } = await supabase.auth.getUser(); const effectiveId = user?.id || profile.id; const { data: passengerProfile } = await supabase.from('profiles').select('is_banned').eq('id', effectiveId).single(); if (passengerProfile?.is_banned) { setRideError('Your account is banned - contact support on 064 101 8991'); return }; await createRide() }
  async function createRide() {
    setLoading(true); setRideError('')
    try {
      const { pCoords, dCoords } = await ensureCoords()
      if (!pCoords || !dCoords || !pickup.trim() || !dropoff.trim()) throw new Error('Choose a pickup and destination.')
      if (!checkServiceArea(dropoff, dCoords)) return
      const { data: { user } } = await supabase.auth.getUser(); const effectiveId = user?.id || profile.id; if (!user) throw new Error('Your session has expired. Please log in again.')
      let quote = fareQuote; const normalizedCat = normalizeCategory(selectedCat); const quoteMatches = quote && normalizeCategory(quote.category) === normalizedCat && quote.pickup?.[0] === pCoords[0] && quote.pickup?.[1] === pCoords[1] && quote.dropoff?.[0] === dCoords[0] && quote.dropoff?.[1] === dCoords[1] && Date.parse(quote.expires_at) > Date.now() + 5000
      if (!quoteMatches) { const { data, error: quoteError } = await supabase.functions.invoke('calculate-fare', { body: { pickup: { lng: pCoords[0], lat: pCoords[1] }, dropoff: { lng: dCoords[0], lat: dCoords[1] }, category: normalizedCat }, }); if (quoteError) throw new Error('Could not calculate a verified fare: ' + quoteError.message); quote = data }
      if (!quote?.quote_id || !Number.isFinite(Number(quote.total_fare || quote.fare)) || Number(quote.total_fare || quote.fare) <= 0 || !Number.isFinite(Number(quote.distance_km))) { throw new Error(quote?.error || 'The fare service returned an invalid quote. Please try again.') }
      let roadRoute: Awaited<ReturnType<typeof getTomTomRoute>> | null = null
      if (!quote.routeGeometry) { try { roadRoute = await getTomTomRoute(pCoords, dCoords) } catch (routeError) { console.warn('TomTom route unavailable; saving the quote route.', routeError) } }
      const routeGeometry = quote.routeGeometry || roadRoute?.geometry || quote.geometry
      const routeCoordinates = parseRouteCoordinates(routeGeometry)
      const savedRoutePolyline = encodeRoutePolyline(routeCoordinates.length >= 2 ? routeCoordinates : [pCoords, dCoords])
      const routeDistanceMeters = Number(quote.routeDistanceMeters || roadRoute?.distance || Number(quote.distance_km) * 1000)
      const routeDurationSeconds = Number(quote.routeDurationSeconds || roadRoute?.duration || Number(quote.duration_min) * 60)
      const finalFare = Number(quote.total_fare || quote.fare)
      setDistance(Number(quote.distance_km)); setDuration(Number(quote.duration_min)); setPrice(finalFare)
      setRoute(toRouteFeature(roadRoute) || toRouteFeature(routeGeometry) || makeStraightFeature(pCoords, dCoords))
      const { data, error } = await supabase.from('rides').insert({ passenger_id: effectiveId, pickup_lat: pCoords[1], pickup_lng: pCoords[0], pickup_address: cleanAddress(pickup), dropoff_lat: dCoords[1], dropoff_lng: dCoords[0], dropoff_address: cleanAddress(dropoff), status: 'searching', fare_quote_id: quote.quote_id, fare: finalFare, fare_amount: finalFare, distance_km: Number(quote.distance_km), distance_meters: routeDistanceMeters, duration_min: Number(quote.duration_min), duration_seconds: routeDurationSeconds, route_polyline: savedRoutePolyline, payment_method: selectedPaymentMethod, ride_category: normalizedCat, ride_type: normalizedCat, } as any).select(RIDE_SELECT_COLUMNS).single()
      if (error) throw error
      if (!data) throw new Error('The ride request was not returned. Please try again.')
      cancelledRideIdRef.current = null; setCancelledRide(null); setCompletedRide(null); setCompletedReceipt(null); setRatingStatus('idle'); setFareQuote(null); setRide(data as Ride); setSheetSnap(50); prevStatusRef.current = data.status
      const { data: dispatchResult, error: dispatchError } = await supabase.rpc('dispatch_ride_to_driver', { ride_id_param: data.id })
      if (dispatchError) throw new Error(`Your ride was created, but nearby drivers could not be notified: ${dispatchError.message}`)
      if (dispatchResult?.success !== true) { setRideError('Your ride is searching, but no eligible driver is available yet. Please keep this screen open or try again shortly.') }
    } catch (error) { console.error('createRide error:', error); setRideError(errMsg(error)) } finally { setLoading(false) }
  }
  async function verifyAndRequestRide(event: FormEvent<HTMLFormElement>) { event.preventDefault(); setVerificationError(''); if (!safetyProfile.selfie_url) { setVerificationError('Take a selfie before continuing.'); return }; const trimmedIdNumber = safetyIdNumber.trim(); const idDocumentUrl = safetyProfile.id_document_url; if (!trimmedIdNumber) { setVerificationError('Enter your SA ID number.'); return }; if (/^\d{13}$/.test(trimmedIdNumber) && !isValidSAID(trimmedIdNumber)) { setVerificationError('Enter a valid 13-digit SA ID.'); return }; if (!idDocumentUrl) { setVerificationError('Upload ID document.'); return }; setLoading(true); try { const { error } = await supabase.rpc('verify_passenger_safety', { p_method: 'id_both', p_id_number: trimmedIdNumber, p_id_document_url: idDocumentUrl }); if (error) throw error; setSafetyProfile(current => ({ ...current, id_number: trimmedIdNumber, id_document_url: idDocumentUrl, id_verified: false, is_verified: false })); setVerificationStatus('pending_verification'); setVerificationLoaded(true); setShowSafetyModal(false); setRideError('Submitted for approval.') } catch (error) { setVerificationError('Could not verify: ' + errMsg(error)) } finally { setLoading(false) } }
  async function sendPassengerSos() { if (!window.confirm('Send SOS? Share your live location with BuddyRide Support?')) return; try { const { data: { user } } = await supabase.auth.getUser(); if (!user) throw new Error('Please log in again'); const coords = liveDriverLocation?.coordinates || location; const { error } = await supabase.from('sos_reports').insert({ user_id: user.id, ride_id: ride?.id || null, message: 'Passenger SOS', status: 'open', type: 'passenger_sos', latitude: coords?.[1] ?? null, longitude: coords?.[0] ?? null, } as any); if (error) throw error; window.alert('SOS sent - Support + driver notified. Stay safe.') } catch (error) { window.alert('SOS failed: ' + errMsg(error)) } }
  async function cancelRide() {
    if (!ride || cancellingRide) return
    setCancellingRide(true); setRideError('')
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser()
      if (authError) throw authError
      if (!user) throw new Error('Your session has expired. Please log in again.')
      const cancelledAt = new Date().toISOString()
      const { data, error: cancelError } = await supabase.from('rides').update({ status: 'cancelled', cancelled_by: 'passenger', cancelled_at: cancelledAt, }).eq('id', ride.id).eq('passenger_id', user.id).select(RIDE_SELECT_COLUMNS).single()
      if (cancelError) throw cancelError
      if (data.status !== 'cancelled') throw new Error('Ride cancellation was not confirmed.')
      const { error: requestsError } = await supabase.from('ride_requests').update({ status: 'cancelled', cancelled_by: 'passenger', cancelled_at: cancelledAt, }).eq('ride_id', ride.id)
      if (requestsError) throw requestsError
      setShowCancelConfirmation(false); handleRideCancelled(data as Ride)
    } catch (error) { setRideError('Could not cancel: ' + errMsg(error)) } finally { setCancellingRide(false) }
  }
  function requestRideCancellation() {
    if (!ride || !['searching', 'accepted', 'arrived'].includes(rideStatus)) return
    const searchingUnderThreeMinutes = rideStatus === 'searching' && Date.now() - Date.parse(ride.created_at || '') < 3 * 60 * 1000
    if (searchingUnderThreeMinutes) void cancelRide()
    else setShowCancelConfirmation(true)
  }
  async function checkPassengerRating(finishedRide: Ride) {
    setRatingStatus('checking'); setRatingCheckError('')
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser()
      if (authError) throw authError
      if (!user) throw new Error('Your session has expired. Please log in again.')
      const [{ data: rating, error: ratingError }, { data: legacyRating, error: legacyError }] = await Promise.all([
        supabase.from('ratings').select('id').eq('ride_id', finishedRide.id).eq('from_user_id', user.id).eq('role', 'passenger_rates_driver').maybeSingle(),
        supabase.from('ride_ratings').select('id,passenger_rating').eq('ride_id', finishedRide.id).eq('passenger_id', user.id).maybeSingle(),
      ])
      if (ratingError) throw ratingError
      if (legacyError) throw legacyError
      const already = !!(rating || legacyRating?.passenger_rating != null)
      if (already) { try { localStorage.setItem('buddyride-dismissed-completed', finishedRide.id) } catch {}; setCompletedRide(null); setCompletedReceipt(null); setRatingStatus('idle'); clearActiveRideState(); return }
      setRatingStatus('available')
    } catch (error) { setRatingCheckError('Could not check your rating: ' + errMsg(error)); setRatingStatus('error') }
  }
  async function finishTrip() {
    const finishedRide = completedRide || completedReceipt
    if (!finishedRide) return
    if (finishedRide.status !== 'completed' || cancelledRideIdRef.current === finishedRide.id) { setRideError('Only completed rides can be rated.'); return }
    if (ratingStatus !== 'available') { setRideError('Rating availability has not been confirmed.'); return }
    if (rating === 0 || !finishedRide.driver_id) { setRideError('Select a star rating before submitting.'); return }
    if (rating < 4 && !ratingComment.trim()) { setRideError('Please add a comment for ratings below 4 stars.'); return }
    setRatingSubmitting(true)
    try { const { error } = await supabase.rpc('submit_ride_rating', { p_ride_id: finishedRide.id, p_rating: rating, p_comment: ratingComment.trim() || null }); if (error) throw error; try { localStorage.setItem('buddyride-dismissed-completed', finishedRide.id) } catch {}; setCompletedReceipt(null); setCompletedRide(null); clearActiveRideState(); setSheetSnap(25); setRating(0); setRatingComment('') } catch (error) { setRideError('Could not submit rating: ' + errMsg(error)) } finally { setRatingSubmitting(false) }
  }
  // FIX 2: dropdown must sit above BottomSheet / map
  const sugStyle = (dark: boolean) => ({ position: 'absolute' as const, top: '52px', left: 0, right: 0, zIndex: 99999, background: dark ? '#2a2a2a' : 'white', border: '1px solid ' + (dark ? '#444' : '#ddd'), borderRadius: '12px', maxHeight: '220px', overflowY: 'auto' as const, boxShadow: '0 12px 32px rgba(0,0,0,0.25)' })
  const sugItemStyle = (dark: boolean) => ({ padding: '12px 14px', borderBottom: '1px solid ' + (dark ? '#333' : '#eee'), cursor: 'pointer', fontSize: '14px', color: dark ? 'white' : 'black' })
  function clearActiveRideState() { setRide(null); setDriverProfile(null); setRoute(undefined); setShowChat(false); setPickup(''); setDropoff(''); setPickupCoords(null); setDropoffCoords(null); setDistance(null); setPrice(null); setShowEstimate(false); setRideError(''); setRating(0); setRatingComment(''); setSheetSnap(25); setPinTarget('pickup') }
  function handleRideCancelled(cancelledRide: Ride) { cancelledRideIdRef.current = cancelledRide.id; setCancelledRide(cancelledRide); setCompletedRide(null); setCompletedReceipt(null); setRatingStatus('idle'); setRatingCheckError(''); clearActiveRideState() }
  function handleRideCompleted(finishedRide: Ride) { if (finishedRide.status !== 'completed' || cancelledRideIdRef.current === finishedRide.id) return; try { const dismissed = localStorage.getItem('buddyride-dismissed-completed'); if (dismissed === finishedRide.id) return } catch {}; setCompletedRide(finishedRide); setCompletedReceipt(null); clearActiveRideState(); void checkPassengerRating(finishedRide) }
  function leaveCompletedRide() { const id = completedRide?.id || completedReceipt?.id; if (id) { try { localStorage.setItem('buddyride-dismissed-completed', id) } catch {} }; setCompletedRide(null); setCompletedReceipt(null); setRatingStatus('idle'); setRatingCheckError(''); clearActiveRideState() }
  async function uploadPassengerVerification(document: PassengerSafetyCapture, photo: Blob) { setVerificationUploadType(document.type); setVerificationError(''); let uploadedPath: string | null = null; let uploadedBucket = ''; try { const { data: { user } } = await supabase.auth.getUser(); if (!user) throw new Error('Not logged in'); const ownerId = user.id; const bucket = document.type === 'passenger_selfie' ? 'safety-selfies' : 'passenger-ids'; uploadedBucket = bucket; let blobToUpload: Blob = photo; try { blobToUpload = await compress(photo) } catch { blobToUpload = photo }; const path = `${ownerId}/${document.type}-${safeUUID()}.jpg`; uploadedPath = path; const { error: uploadError } = await supabase.storage.from(bucket).upload(path, blobToUpload, { contentType: 'image/jpeg', upsert: true }); if (uploadError) throw new Error(uploadError.message); const storageRef = `${bucket}:${path}`; const { data: urlData } = supabase.storage.from(bucket).getPublicUrl(path); const publicUrl = urlData.publicUrl; const savedValue = publicUrl && publicUrl.startsWith('https://') ? publicUrl : storageRef; const idSavedValue = document.type === 'passenger_id' ? storageRef : savedValue; const profileField = document.type === 'passenger_selfie' ? { selfie_url: savedValue } : { id_document_url: idSavedValue }; const { error: saveError } = await supabase.from('profiles').update(profileField).eq('id', ownerId); if (saveError) { await supabase.storage.from(bucket).remove([path]).catch(()=>{}); throw new Error(saveError.message) }; setSafetyProfile(current => document.type === 'passenger_selfie' ? { ...current, selfie_url: savedValue } : { ...current, id_document_url: idSavedValue }) } catch (error) { if (uploadedPath && uploadedBucket) await supabase.storage.from(uploadedBucket).remove([uploadedPath]).catch(()=>{}); const message = error instanceof Error ? error.message : errMsg(error); setVerificationError(message); setUploadToast(message); if (uploadToastTimer.current) window.clearTimeout(uploadToastTimer.current); uploadToastTimer.current = window.setTimeout(() => setUploadToast(''), 4000) as any } finally { setVerificationUploadType(null) } }
  function closeVerificationCamera() { cameraStreamRef.current?.getTracks().forEach(track => track.stop()); cameraStreamRef.current = null; setCameraDocument(null); setCameraError(''); setCameraReady(false) }
  async function handleGalleryFile(file: File) { const doc = galleryDocRef.current || cameraDocument; if (!doc) return; closeVerificationCamera(); await uploadPassengerVerification(doc, file) }
  async function captureVerificationPhoto() { const video = cameraVideoRef.current; const verificationDocument = cameraDocument; if (!video || !verificationDocument || !video.videoWidth || !video.videoHeight) { setCameraError('Camera not ready'); return }; const canvas = window.document.createElement('canvas'); canvas.width = video.videoWidth; canvas.height = video.videoHeight; const context = canvas.getContext('2d'); if (!context) { setCameraError('Could not capture'); return }; context.drawImage(video, 0, 0, canvas.width, canvas.height); const photo = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85)); if (!photo) { setCameraError('Could not capture'); return }; closeVerificationCamera(); await uploadPassengerVerification(verificationDocument, photo) }
  function playRideStatusSound(type: 'accept' | 'arrived' | 'start' | 'complete' | 'cancel' = 'accept') { const sounds: any = { accept: 'https://cdn.pixabay.com/download/audio/2021/08/04/audio_0625c8b9d2.mp3?filename=success-1-6297.mp3', arrived: 'https://cdn.pixabay.com/download/audio/2021/08/04/audio_0625c8b9d2.mp3?filename=notification-2-269292.mp3', start: 'https://cdn.pixabay.com/download/audio/2022/03/24/audio_1d171a2a6f.mp3?filename=notification-sound-7062.mp3', complete: 'https://cdn.pixabay.com/download/audio/2021/08/04/audio_0625c8b9d2.mp3?filename=success-1-6297.mp3', cancel: 'https://cdn.pixabay.com/download/audio/2021/08/04/audio_0625c8b9d2.mp3?filename=notification-sound-7062.mp3' }; try { const audio = new Audio(sounds[type]); audio.volume = 1.0; audio.play().catch(() => {}) } catch {}; if ('vibrate' in navigator) { if (type === 'arrived') navigator.vibrate([200, 100, 200, 100, 400]); else if (type === 'cancel') navigator.vibrate([500, 200, 500]); else navigator.vibrate(300) } }
  return <div className={'ride-app ride-app--light'} style={{ position: 'relative', height: '100dvh', overflow: 'hidden', background: bg, color: text, paddingTop: 'env(safe-area-inset-top)' }}>
    <input ref={galleryInputRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" style={{ display: 'none' }} onChange={e => { const f = e.target.files?.[0] as any; if (f) void handleGalleryFile(f); e.currentTarget.value = '' }} />
    {uploadToast && <div role="alert" style={{ position: 'fixed', left: 16, right: 16, bottom: 24, zIndex: 100002, margin: '0 auto', maxWidth: 480, padding: '12px 16px', borderRadius: 10, background: '#b91c1c', color: 'white', fontWeight: 700 }}>Upload failed: {uploadToast}</div>}
    {showSafetyModal && <PassengerSafetyModal dark={false} avatarUrl={safetyProfile.selfie_url} idDocumentUrl={safetyProfile.id_document_url} idNumber={safetyIdNumber} loading={loading} uploading={verificationUploadType !== null} error={verificationError} onIdNumberChange={setSafetyIdNumber} onOpenCamera={type => { const cap = type === 'passenger_selfie' ? PASSENGER_SAFETY_CAPTURES[0] : PASSENGER_SAFETY_CAPTURES[1]; galleryDocRef.current = cap; setCameraDocument(cap) }} onSubmit={event => { void verifyAndRequestRide(event) }} onClose={() => setShowSafetyModal(false)} />}
    {cameraDocument && <div role="dialog" aria-modal="true" style={{ position: 'fixed', inset: 0, zIndex: 100002, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18, background: 'rgba(0,0,0,.88)' }}><section style={{ width: '100%', maxWidth: 480, padding: 16, borderRadius: 18, background: bgCard, color: text }}><h2 style={{ margin: '0 0 12px' }}>{cameraDocument.action}</h2><video ref={cameraVideoRef} autoPlay playsInline muted style={{ display: 'block', width: '100%', maxHeight: '60vh', borderRadius: 12, background: '#111', objectFit: 'cover' }} />{cameraError && <p role="alert" style={{ color: '#dc2626', fontSize: 13 }}>{cameraError}</p>}<div style={{ display: 'grid', gap: 10, marginTop: 12 }}><div style={{ display: 'flex', gap: 10 }}><button type="button" onClick={closeVerificationCamera} style={{ flex: 1, padding: 13, borderRadius: 12, border: '1px solid ' + border, background: bg2, color: text }}>Cancel</button><button type="button" onClick={() => void captureVerificationPhoto()} disabled={!cameraReady} style={{ flex: 1, padding: 13, borderRadius: 12, border: 'none', background: cameraReady ? BLUE : '#555', color: 'white', fontWeight: 700 }}>Capture</button></div><button type="button" onClick={() => { galleryDocRef.current = cameraDocument; galleryInputRef.current?.click() }} style={{ width: '100%', padding: 13, borderRadius: 12, border: `2px solid ${BLUE}`, background: bgCard, color: BLUE, fontWeight: 800 }}>🖼️ Choose from Gallery instead</button></div></section></div>}
    {outOfService && <div style={{ position:'fixed', inset:0, zIndex:100003, background: bg, display:'grid', placeItems:'center', padding:24, textAlign:'center' }}><div><div style={{fontSize:80}}>😭</div><h2 style={{color: text}}>Out Of Service Area</h2><p style={{color: muted, lineHeight:1.6}}>Apologies! We are currently not serving in <strong style={{color:BLUE}}>{outOfServicePlace}</strong>. Our services are only available in <span style={{color:BLUE, fontWeight:700}}>Polokwane, Tzaneen, Giyani, Thohoyandou, Mankweng, Seshego, Mokopane, Makhado, Lebowakgomo + TSHWANE, Soweto, EastRand, Soshanguve, Vaal, Johannesburg, Klerksdorp, Durban, Pietermaritzburg, Potchefstroom.</span></p><button onClick={()=>{ setOutOfService(false); setDropoff(''); setDropoffCoords(null); setPrice(null) }} style={{width:'100%', marginTop:12, background:BLUE, color:'#fff', border:0, borderRadius:12, padding:14, fontWeight:800}}>Try other Location</button><button onClick={()=>{ setOutOfService(false) }} style={{width:'100%', marginTop:8, background:bg2, color:text, border:'1px solid '+border, borderRadius:12, padding:14, fontWeight:700}}>Back to Home</button></div></div>}
    {ride && rideStatus==='searching' && <div style={{ position:'fixed', inset:0, zIndex:9998, background: bg, display:'grid', placeItems:'start center', paddingTop:'calc(env(safe-area-inset-top) + 12px)' }}><div style={{ width:'100%', maxWidth:480, padding:16, textAlign:'left' }}><div style={{ height:220, position:'relative', display:'grid', placeItems:'center', background: bg2, borderRadius:20, border: '1px solid '+border }}><div style={{ width:140, height:140, borderRadius:70, background:'rgba(0,102,255,0.15)', animation:'bro-pulse 1.8s infinite', display:'grid', placeItems:'center' }}><div style={{ width:60, height:60, borderRadius:30, background:BLUE, display:'grid', placeItems:'center', fontSize:24 }}>📍</div></div></div><h3 style={{ margin:'16px 0 4px', color: text }}>Finding nearest Buddy — {selectedCategoryLabel}</h3><p style={{ margin:'0 0 12px', color: muted, fontSize:13 }}>Searching... 0:{String(searchSec).padStart(2,'0')}</p><div style={{ background: bgCard, border: '1px solid '+border, borderRadius:12, padding:12, display:'grid', gap:8, fontSize:13, color: text }}><div>● Pickup: <strong>{ride.pickup_address}</strong></div><div>● Destination: <strong>{ride.dropoff_address}</strong></div><div style={{ display:'flex', justifyContent:'space-between' }}><span style={{color: muted}}>{paymentMethod === 'card' ? 'Card' : 'Cash'} - Fixed Fare</span><strong>R {ride.fare}</strong></div></div>{rideError && <p role="alert" style={{ color: '#b91c1c', fontSize: 13 }}>{rideError}</p>}<button disabled={cancellingRide} onClick={requestRideCancellation} style={{ width:'100%', marginTop:16, background:'none', border:0, color:'#FF6B6B', fontWeight:800, opacity:cancellingRide ? 0.6 : 1 }}>{cancellingRide ? 'Cancelling…' : 'Cancel ride'}</button></div><style>{'@keyframes bro-pulse{0%{transform:scale(1)}50%{transform:scale(1.15)}100%{transform:scale(1)}}'}</style></div>}
    <header className="ride-header" style={{ zIndex: 100, display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px', background: BLUE, color: 'white', borderBottom: '1px solid ' + BLUE, minHeight: 56, position: 'relative' }}>
      <PassengerNavigationMenu profile={profile} theme={theme} onThemeChange={() => {}} onSignOut={() => { void supabase.auth.signOut() }} verificationStatus={verificationStatus} verificationRejectionReason={verificationRejectionReason} onReuploadVerification={() => { setVerificationError(''); setShowSafetyModal(true) }} />
      <div style={{ flex: 1, minWidth: 0, display: 'grid', gap: 1 }}><strong style={{ fontSize: 16, fontWeight: 800, letterSpacing: '-0.2px', lineHeight: 1.1, color: 'white' }}>BuddyRide</strong><span style={{ fontSize: 12, fontWeight: 600, color: '#DBEAFE', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{formatDisplayName(profile.full_name)} {isVerified && <span style={{ color: '#A7F3D0' }}>● Verified</span>}</span></div>
      <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexShrink: 0 }}><button type="button" className="sos-btn" onClick={() => void sendPassengerSos()} aria-label="Send emergency SOS" style={{ height: 36, padding: '0 14px', borderRadius: 20, background: '#dc2626', color: 'white', border: 0, fontWeight: 900, fontSize: 13 }}>SOS</button></div>
    </header>
    {cancelledRide && <div role="dialog" aria-modal="true" aria-labelledby="cancelled-ride-title" style={{ position: 'fixed', inset: 0, zIndex: 200000, display: 'grid', placeItems: 'center', padding: 24, background: '#0b1120', color: '#f8fafc', textAlign: 'center' }}><section style={{ width: '100%', maxWidth: 420, padding: 24, borderRadius: 22, background: '#111a2a', border: '1px solid #29364a' }}><div style={{ fontSize: 54, marginBottom: 8 }}>✕</div><h1 id="cancelled-ride-title" style={{ margin: '0 0 8px', fontSize: 26 }}>Trip Cancelled</h1><p style={{ margin: '0 0 20px', color: '#aeb9cb' }}>{cancelledRide.cancelled_by === 'driver' ? 'Driver cancelled' : cancelledRide.cancelled_by === 'admin' ? 'BuddyRide cancelled' : 'You cancelled'}{(cancelledRide.cancelled_reason || cancelledRide.cancel_reason) ? ` • ${cancelledRide.cancelled_reason || cancelledRide.cancel_reason}` : ''}</p><button type="button" onClick={() => { setCancelledRide(null); clearActiveRideState() }} style={{ width: '100%', minHeight: 50, border: 0, borderRadius: 14, background: BLUE, color: 'white', fontWeight: 800, fontSize: 16 }}>Book a new ride</button></section></div>}
    {showCancelConfirmation && ride && <div role="dialog" aria-modal="true" aria-labelledby="cancel-confirm-title" style={{ position: 'fixed', inset: 0, zIndex: 120000, display: 'grid', placeItems: 'center', padding: 20, background: 'rgba(0,0,0,.68)' }}><section style={{ width: '100%', maxWidth: 400, padding: 22, borderRadius: 20, background: '#111a2a', color: '#f8fafc', border: '1px solid #29364a' }}><h2 id="cancel-confirm-title" style={{ margin: '0 0 10px', fontSize: 20 }}>Cancel this ride?</h2><p style={{ margin: '0 0 20px', color: '#aeb9cb' }}>{['accepted', 'arrived', 'driver_arrived'].includes(rideStatus) ? 'Driver is on the way. Cancel anyway?' : 'Your ride has been searching for 3 minutes. Cancel anyway?'}</p><div style={{ display: 'flex', gap: 10 }}><button type="button" disabled={cancellingRide} onClick={() => { setShowCancelConfirmation(false); void cancelRide() }} style={{ flex: 1, minHeight: 48, border: 0, borderRadius: 12, background: '#dc2626', color: 'white', fontWeight: 800 }}>{cancellingRide ? 'Cancelling…' : 'Yes, Cancel'}</button><button type="button" disabled={cancellingRide} onClick={() => setShowCancelConfirmation(false)} style={{ flex: 1, minHeight: 48, border: '1px solid #334155', borderRadius: 12, background: '#1e293b', color: 'white', fontWeight: 800 }}>Keep ride</button></div></section></div>}
    <div style={{ position: 'absolute', inset: '0 0 0 0', top: 'calc(env(safe-area-inset-top) + 56px)', bottom: 0, zIndex: 1 }}>
      <Suspense fallback={<div aria-label="Loading map" style={{ width: '100%', height: '100%', background: bg2 }} />}>
        <PassengerTomTomMap center={mapCenter} route={passengerMapRoute} routeColor={passengerMapRouteColor} routeDashed={passengerMapRouteDashed} fitRoute={!passengerMapRouteDashed} pickupLocation={ride && ['searching', ...acceptedStatuses].includes(rideStatus) ? pickupLocation : undefined} driverLocation={ride && rideStatus !== 'searching' ? liveDriverLocation?.coordinates : undefined} accuracy={gpsAccuracy} availableCars={!ride && !completedRide && !completedReceipt ? nearbyCars : []} theme={theme} onMapMove={ride || completedRide || completedReceipt ? undefined : onMapMove} />
      </Suspense>
      {!ride && !completedRide && !completedReceipt && (<><div aria-hidden="true" style={{ position: 'absolute', left: '50%', top: '50%', zIndex: 300, transform: `translate(-50%, -100%) translateY(${isMapMoving ? -8 : 0})`, fontSize: '34px', lineHeight: 1, pointerEvents: 'none', transition: 'transform 0.15s' }}>📍</div>{sheetSnap === 25 && <div style={{ position: 'absolute', left: '50%', top: 'calc(50% + 8px)', transform: 'translateX(-50%)', zIndex: 300, pointerEvents: 'none', background: BLUE, color: 'white', fontSize: 10, fontWeight: 800, padding: '3px 8px', borderRadius: 999, whiteSpace: 'nowrap' }}>{pinTarget === 'pickup' ? 'PICKUP PIN - drag map to set pickup' : 'DROP-OFF PIN - drag map'}</div>}</>)}
      <button aria-label="Center map on my location" onClick={useMyLocation} style={{ position: 'absolute', right: '16px', bottom: '100px', zIndex: 400, width: '48px', height: '48px', borderRadius: '24px', background: BLUE, color: 'white', border: 'none', fontSize: '22px', boxShadow: '0 4px 12px rgba(0,102,255,.4)' }}>📍</button>
    </div>
    <div style={{ position: 'absolute', inset: 'auto 0 0', height: '90dvh', zIndex: 60, pointerEvents: 'none' }}>
      <BottomSheet snapPoint={sheetSnap} onSnapChange={setSheetSnap} theme={theme} fitToSnap>
        {!ride && !completedRide && !completedReceipt && (<>
          <div style={{ display: 'grid', gap: 4, margin: '-16px -16px 12px', padding: '16px', background: BLUE, borderRadius: '16px 16px 0 0' }}><h2 style={{ margin: 0, fontSize: 21, fontWeight: 800, color: 'white' }}>Where are you going?</h2><span style={{ fontSize: 13, color: '#DBEAFE', fontWeight: 500 }}>Hi {firstName(profile.full_name)} {isVerified ? <span style={{ color: '#A7F3D0', fontWeight: 700 }}>● Verified</span> : <span>• Ready to ride — Drag map to set pickup</span>}</span></div>
          {saved.length > 0 && (<div style={{ display:'flex', gap:8, overflowX:'auto', marginBottom:10, paddingBottom:2 }}>{saved.map(p => (<div key={p.id} style={{ display:'flex', alignItems:'center', background: BLUE_LIGHT, border:`1px solid #BFD6FF`, borderRadius:999, padding:'6px 6px 6px 10px', whiteSpace:'nowrap' }}><button onClick={() => useSavedPlace(p)} style={{ background:'none', border:'none', color:BLUE, fontWeight:800, fontSize:13 }}>{p.label === 'Home' ? '🏠' : p.label === 'Work' ? '💼' : '⭐'} {p.label}</button><button onClick={async()=>{ if(confirm(`Delete ${p.label}?`)){ await deleteSavedPlace(p.id); setSaved(await getSavedPlaces()) } }} style={{ background:'none', border:'none', color:muted, fontSize:12, marginLeft:4 }}>✕</button></div>))}</div>)}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <button onClick={() => void requestFromCurrentLocation()} disabled={loading} style={{ width: '100%', padding: 14, borderRadius: 16, border: `1px solid ${BLUE_DARK}`, background: loading ? BLUE_DARK : BLUE, color: 'white', fontWeight: 800, fontSize: 14, boxShadow: '0 4px 12px rgba(0,102,255,.3)' }}>{loading ? '⏳ Getting GPS & Sending...' : '📍 Tap to Send — Request from Current Location'}</button>
            <div style={{ textAlign: 'center', fontSize: 11, color: muted, marginTop: -4 }}>If destination is already typed, this sends instantly. If not, it sets your GPS as Pickup.</div>
            <div style={{ position: 'relative' }}><div style={{ position:'absolute', left:14, top:13, zIndex:2, fontSize:14 }}>🟢</div><input value={pickup} onFocus={() => { setPinTarget('pickup'); setSheetSnap(25) }} onChange={e => onPickupChange(e.target.value)} placeholder="Pickup location" style={{ width: '100%', height: 48, padding: '14px 14px 14px 38px', borderRadius: '16px', border: '1px solid ' + border, background: bgCard, color: text, boxSizing: 'border-box', fontSize: 14, fontWeight: 600 }} />{showPickupSug && <div style={sugStyle(false) as any}>{pickupSuggestions.map((s, i) => (<div key={i} onClick={() => selectPickupSuggestion(s)} style={sugItemStyle(false)}>📍 {s.place_name}</div>))}</div>}</div>
            <div style={{ position: 'relative' }}><div style={{ position:'absolute', left:14, top:13, zIndex:2, fontSize:14 }}>🔴</div><input value={dropoff} onFocus={() => { setPinTarget('dropoff'); setSheetSnap(50) }} onChange={e => onDropoffChange(e.target.value)} placeholder="Where to?" style={{ width: '100%', height: 48, padding: '14px 14px 14px 38px', borderRadius: '16px', border: '1px solid ' + border, background: bgCard, color: text, boxSizing: 'border-box', fontSize: 14, fontWeight: 600 }} />{showDropoffSug && <div style={sugStyle(false) as any}>{dropoffSuggestions.map((s, i) => (<div key={i} onClick={() => selectDropoffSuggestion(s)} style={sugItemStyle(false)}>📍 {s.place_name}</div>))}</div>}</div>
            <div style={{ display:'flex', gap:8 }}><button onClick={()=>saveCurrentPlace('pickup')} style={{ fontSize:12, fontWeight:700, color:BLUE, background:'none', border:'none' }}>⭐ Save Pickup</button><button onClick={()=>saveCurrentPlace('dropoff')} style={{ fontSize:12, fontWeight:700, color:BLUE, background:'none', border:'none' }}>⭐ Save Destination</button></div>
            <div><h3 style={{ margin: '8px 0 8px', fontSize: 15, fontWeight: 800, color: text }}>Choose a ride</h3><div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: 4 }}>{categories.map(cat => { const isSel = selectedCat === cat.id; return <button key={cat.id} onClick={() => { setSelectedCat(cat.id); setFareQuote(null); setPrice(null); setShowEstimate(false) }} style={{ minWidth: '120px', padding: '12px 10px', borderRadius: '16px', border: isSel ? `2px solid ${BLUE}` : '1px solid ' + border, background: isSel ? BLUE : bgCard, color: isSel ? 'white' : text, textAlign: 'left' }}><div style={{ fontSize: '22px' }}>{(cat as any).icon}</div><div style={{ fontWeight: '800', fontSize: '13px', marginTop: 6 }}>{(cat as any).name}</div><div style={{ fontSize: '11px', color: isSel ? 'rgba(255,255,255,0.85)' : muted }}>{(cat as any).seats || ''} • {(cat as any).desc || ''}</div>{isSel && showEstimate && displayPrice !== null && <div style={{ fontWeight: '900', color: 'white', fontSize: '13px', marginTop: 4 }}>R {displayPrice}</div>}</button> })}</div></div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button type="button" onClick={() => setSelectedPaymentMethod('cash')} style={{ padding: 12, borderRadius: 14, border: selectedPaymentMethod === 'cash' ? `2px solid ${BLUE}` : `1px solid ${border}`, background: selectedPaymentMethod === 'cash' ? BLUE : bgCard, color: selectedPaymentMethod === 'cash' ? 'white' : text, fontWeight: 800 }}>💵 Cash</button>
              <button type="button" onClick={() => setSelectedPaymentMethod('card')} style={{ padding: 12, borderRadius: 14, border: selectedPaymentMethod === 'card' ? `2px solid ${BLUE}` : `1px solid ${border}`, background: selectedPaymentMethod === 'card' ? BLUE : bgCard, color: selectedPaymentMethod === 'card' ? 'white' : text, fontWeight: 800 }}>💳 Card</button>
            </div>
            {showEstimate && displayPrice !== null && (<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 16, background: BLUE_LIGHT, borderRadius: 14, padding: 12, border: '1px solid #BFD6FF' }}><div style={{ textAlign:'center' }}><div style={{ fontWeight:900, fontSize:22, color: BLUE }}>R {displayPrice}</div><div style={{ fontSize:11, color: muted }}>Fixed Fare • {selectedCategoryLabel} • {selectedPaymentMethod === 'card' ? 'Card' : 'Cash'} • No negotiation</div></div></div>)}
            {rideError && <p role="alert" style={{ margin: 0, color: '#b91c1c', fontSize: 13, background: '#fee', padding: 8, borderRadius: 8 }}>{rideError}</p>}
            <div style={{ position: 'sticky', bottom: 0, zIndex: 2, display: 'flex', gap: '10px', padding: '10px 0 calc(10px + env(safe-area-inset-bottom))', background: bgCard, borderTop: '1px solid ' + border }}><button onClick={calculateEstimate} style={{ flex: 1, minHeight: '52px', padding: '14px', borderRadius: '16px', border: '1px solid ' + BLUE, background: BLUE, color: 'white', fontWeight: 800 }}>Estimate</button><button onClick={() => { void requestRide() }} disabled={loading} style={{ flex: 1.5, minHeight: '52px', padding: '14px', borderRadius: '16px', border: 'none', background: loading ? '#555' : BLUE, color: 'white', fontWeight: 800, fontSize: 15, boxShadow: '0 4px 12px rgba(0,102,255,.3)' }}>{loading ? 'Finding…' : displayPrice ? `Request — R${displayPrice}` : 'Request Ride'}</button></div>
            {showEstimate && distance !== null && displayPrice !== null && (<div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 14px', borderRadius: '12px', background: bgCard, border: '1px solid '+border, fontSize: 13, color: text }}><span>{distance.toFixed(1)} km • {duration} min</span><span style={{ fontWeight: 'bold' }}>R {displayPrice.toFixed(0)} • {selectedCategoryLabel}</span></div>)}
            <p style={{fontSize:11,color:muted,textAlign:'center', margin:0}}>Cash or card is paid directly to your driver • POPIA: Trip data kept 6 months</p>
          </div>
        </>)}
        {ride && rideStatus !== 'searching' && (
          <div style={{ padding: 16 }}>
            <h3 style={{ margin: '0 0 6px', color: text }}>{ride.status} • {CATEGORIES.find(c => c.id === normalizeCategory(ride.ride_category || (ride as any).ride_type))?.name || selectedCategoryLabel}</h3>
            <p style={{ margin: '0 0 8px', color: muted, fontSize: 14 }}>R {ride.fare} • {ride.payment_method} • {ride.distance_km?.toFixed(1)} km</p>
            <p style={{ margin: 0, fontSize: 13, color: text }}>From: {ride.pickup_address}</p>
            <p style={{ margin: '0 0 12px', fontSize: 13, color: text }}>To: {ride.dropoff_address}</p>
            {rideError && <p role="alert" style={{ color: '#b91c1c', fontSize: 13 }}>{rideError}</p>}
            {pickupDistanceRemaining !== null && (<p style={{ margin: '0 0 12px', color: BLUE, fontWeight: 800, fontSize: 13 }}>Driver about {pickupDistanceRemaining.toFixed(1)} km away • approximately {Math.max(1, Math.ceil(pickupDistanceRemaining / 30 * 60))} min</p>)}
            {rideStatus === 'in_progress' && routeRemaining && (<p style={{ margin: '0 0 12px', color: BLUE, fontWeight: 800, fontSize: 13 }}>Approximately {routeRemaining.distanceKm.toFixed(1)} km • {Math.max(1, Math.ceil(routeRemaining.durationMin))} min remaining</p>)}
            {driverProfile && (<div style={{ display: 'flex', gap: 12, background: BLUE_LIGHT, padding: 12, borderRadius: 16, marginBottom: 12, alignItems: 'center', border: '1px solid ' + border }}><div style={{ width: 48, height: 48, borderRadius: 24, background: BLUE, color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 900, fontSize: 20 }}>{driverProfile.full_name?.[0] || 'D'}</div><div style={{ flex: 1 }}><div style={{ fontWeight: 900, color: text }}>{driverProfile.full_name}{driverProfile.rating != null ? ` • ${Number(driverProfile.rating).toFixed(1)}★` : ' • New driver'}</div><div style={{ fontSize: 12, color: muted }}>{driverProfile.car_color} {driverProfile.car_model || driverProfile.car_make} • {driverProfile.car_plate || driverProfile.license_plate}</div></div><button onClick={() => setShowChat(true)} style={{ width: 44, height: 44, borderRadius: 22, background: BLUE, border: 'none', fontSize: 20, color: 'white' }}>💬</button></div>)}
            <div style={{ display: 'flex', gap: 8, marginTop: 12 }}><button onClick={() => setShowChat(true)} style={{ flex: 1, minHeight: 44, padding: 12, borderRadius: 12, border: '1px solid ' + border, background: bgCard, color: text, fontWeight: 'bold' }}>💬 Chat</button>{['accepted', 'arrived'].includes(rideStatus) && <button disabled={cancellingRide} onClick={requestRideCancellation} style={{ flex: 1, minHeight: 44, padding: 12, background: '#ff3b30', color: 'white', borderRadius: 12, border: 'none', fontWeight: 'bold', opacity: cancellingRide ? 0.6 : 1 }}>{cancellingRide ? 'Cancelling…' : 'Cancel'}</button>}</div>
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}><button onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(`Track my BuddyRide ${ride.id} ${ride.pickup_address} → ${ride.dropoff_address}`)}`, '_blank')} style={{ flex: 1, minHeight: 44, padding: 10, borderRadius: 10, background: '#EFF6FF', color: BLUE, border: '1px solid #BFD6FF', fontWeight: 700, fontSize: 12 }}>📤 Share Trip</button><button onClick={() => { const report = prompt('Report driver / trip?'); if (report) supabase.from('complaints').insert({ ride_id: ride.id, passenger_id: profile.id, driver_id: ride.driver_id, reason: report }).then(({ error }) => { if (error) alert(error.message); else alert('Report sent to BuddyRide Support') }) }} style={{ flex: 1, minHeight: 44, padding: 10, borderRadius: 10, background: '#F8FAFF', border: `1px solid ${border}`, fontWeight: 700, fontSize: 12 }}>⚠️ Report</button></div>
            <p style={{ fontSize: 11, color: muted, textAlign: 'center', marginTop: 8 }}>Receipt auto on Complete • POPIA 6 months • SOS in header</p>
          </div>
        )}
        {receiptRide && (
          <div style={{ padding: 16, textAlign: 'center' }}>
            <div style={{ fontSize: 48 }}>✅</div>
            <h2 style={{ margin: '8px 0', color: text }}>Trip Completed!</h2>
            <h1 style={{ color: BLUE, margin: '4px 0' }}>R {receiptRide.fare}</h1>
            <p style={{ color: muted }}>🧾 Receipt: R {receiptRide.fare} • {receiptRide.payment_method || paymentMethod} • {receiptRide.pickup_address} → {receiptRide.dropoff_address}</p>
            {ratingStatus === 'checking' && <p role="status" style={{ color: muted }}>Checking your rating…</p>}
            {ratingStatus === 'error' && <p role="alert" style={{ color: '#b91c1c' }}>{ratingCheckError}</p>}
            {(ratingStatus === 'already_rated' || completedReceipt) && <p role="status" style={{ color: muted }}>You already rated this trip.</p>}
            {ratingStatus === 'available' && completedRide && <><p style={{ color: muted }}>Rate your driver</p><div style={{ display: 'flex', gap: 4, justifyContent: 'center', margin: '12px 0' }}>{[1, 2, 3, 4, 5].map(stars => (<button key={stars} onClick={() => setRating(stars)} aria-label={`${stars} stars`} style={{ minWidth: 44, minHeight: 44, fontSize: 36, background: 'none', border: 'none', color: rating >= stars ? BLUE : muted }}>{rating >= stars ? '★' : '☆'}</button>))}</div><textarea value={ratingComment} onChange={event => setRatingComment(event.target.value)} placeholder={rating > 0 && rating < 4 ? 'Comment required for ratings below 4 stars' : 'Comment (optional)'} style={{ width: '100%', minHeight: 80, padding: 12, borderRadius: 12, background: bgCard, color: text, boxSizing: 'border-box', border: '1px solid ' + border }} />{rideError && <p role="alert" style={{ color: '#b91c1c', fontSize: 13 }}>{rideError}</p>}<button onClick={() => void finishTrip()} disabled={ratingSubmitting || rating === 0 || (rating < 4 && !ratingComment.trim())} style={{ width: '100%', minHeight: 48, marginTop: 12, padding: 16, borderRadius: 14, background: ratingSubmitting || rating === 0 || (rating < 4 && !ratingComment.trim()) ? '#98A2B3' : BLUE, color: 'white', border: 'none', fontWeight: 'bold' }}>{ratingSubmitting ? 'Submitting…' : rating === 0 ? 'Select Stars' : rating < 4 && !ratingComment.trim() ? 'Add a comment' : 'Submit'}</button></>}
            {(ratingStatus === 'already_rated' || ratingStatus === 'error' || completedReceipt) && <button type="button" onClick={leaveCompletedRide} style={{ width: '100%', minHeight: 48, marginTop: 12, border: 0, borderRadius: 14, background: BLUE, color: 'white', fontWeight: 800 }}>Back to Home</button>}
          </div>
        )}
      </BottomSheet>
    </div>
    {showChat && ride && <div style={{position:'fixed', inset:0, zIndex:9999, background:'rgba(0,0,0,0.6)', display:'flex', alignItems:'flex-end'}}><div style={{background:bgCard, width:'100%', borderTopLeftRadius:32, borderTopRightRadius:32, height:'75vh', display:'flex', flexDirection:'column'}}><div style={{padding:16, display:'flex', justifyContent:'space-between', borderBottom:'1px solid '+border}}><b style={{color: text}}>Chat with Driver</b><button onClick={()=>setShowChat(false)} style={{width:36, height:36, borderRadius:18, border:'1px solid '+border, background:bg2, color:text}}>✕</button></div><div style={{flex:1, overflow:'hidden'}}><RideChat rideId={ride.id} myId={profile.id} /></div></div></div>}
  </div>
}