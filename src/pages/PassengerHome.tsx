// src/pages/PassengerHome.tsx
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { BottomSheet, type BottomSheetSnapPoint } from '../components/BottomSheet'
import { PassengerNavigationMenu } from '../components/PassengerNavigationMenu'
import { PassengerSafetyModal } from '../components/PassengerSafetyModal'
import { RideChat } from '../components/RideChat'
import { reverseTomTom } from '../lib/tomtom'
import { getSavedPlaces, addSavedPlace, deleteSavedPlace, type SavedPlace } from '../lib/savedPlaces'
import { createRealtimeChannel } from '../lib/realtime'
import { supabase, type Profile } from '../lib/supabase'
import { usePlaceSearch, geocodeAddress } from '../hooks/usePlaceSearch'
import { useFareEstimate } from '../hooks/useFareEstimate'
import { usePassengerRide } from '../hooks/usePassengerRide'
import { usePassengerSafety } from '../hooks/usePassengerSafety'
import { BLUE, BLUE_DARK, BLUE_LIGHT, cleanAddress, errMsg, firstName, formatDisplayName, normalizeCategory } from '../lib/passengerHelpers'
import { parseRouteCoordinates } from '../lib/routePolyline'

const PassengerTomTomMap = lazy(() => import('../components/PassengerTomTomMap').then(m => ({ default: m.PassengerTomTomMap })))

const CATEGORIES = [
  { id: 'buddy_lite', name: 'Buddy Lite', icon: '🛺', seats: '2 seats', desc: 'Small & cheapest' },
  { id: 'buddy_plus', name: 'Buddy Plus', icon: '🚗', seats: '3 seats', desc: 'Standard - popular' },
  { id: 'buddy_max', name: 'Buddy Max', icon: '🚐', seats: '7 seats', desc: 'Family van' },
]

// ===== FIXED: NORMALIZE TO [lng, lat] =====
// SA: lng 16-33 positive, lat -35 to -22 negative
// If we get [lat, lng] = [-25.7, 28.2], swap to [28.2, -25.7]
function toLngLat(c: any): [number, number] | null {
  if (!c || !Array.isArray(c) || c.length < 2) return null
  const a = Number(c[0]), b = Number(c[1])
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null
  if (a > 0 && a < 40 && b < 0 && b > -40) return [a, b]
  if (a < 0 && a > -40 && b > 0 && b < 40) return [b, a]
  return [a, b]
}
function normCoords(list: any[]): [number, number][] {
  return (list || []).map(toLngLat).filter((x): x is [number, number] => !!x)
}
function toRouteFeature(raw: any) {
  if (!raw) return undefined
  // Already a Feature with coords
  const coords = normCoords(parseRouteCoordinates(raw))
  if (coords.length < 2) return undefined
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: coords },
    distanceKm: (raw as any)?.distanceKm ?? ((raw as any)?.distance ? (raw as any).distance / 1000 : undefined),
    durationMin: (raw as any)?.durationMin ?? ((raw as any)?.duration ? (raw as any).duration / 60 : undefined),
    distance: (raw as any)?.distance,
    duration: (raw as any)?.duration,
    steps: (raw as any)?.steps || [],
  }
}
function straightFeature(from: [number, number], to: [number, number]) {
  const f = toLngLat(from)!, t = toLngLat(to)!
  return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [f, t] }, steps: [] }
}

export function PassengerHome({ profile }: { profile: Profile }) {
  const [location, setLocation] = useState<[number, number] | null>(null)
  const [mapCenter, setMapCenter] = useState<[number, number] | null>(null)
  const [gpsAccuracy, setGpsAccuracy] = useState<number | null>(null)
  const [selectedCat, setSelectedCat] = useState('buddy_plus')
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<'cash' | 'card'>('cash')
  const [sheetSnap, setSheetSnap] = useState<BottomSheetSnapPoint>(25)
  const [nearbyCars, setNearbyCars] = useState<any[]>([])
  const [showChat, setShowChat] = useState(false)
  const [saved, setSaved] = useState<SavedPlace[]>([])
  const [loading, setLoading] = useState(false)
  const [userPinned, setUserPinned] = useState(false)
  const userPinnedRef = useRef(false)
  const setPinned = (v: boolean) => { userPinnedRef.current = v; setUserPinned(v) }

  const theme = 'light' as const
  const bg = '#E6F0FF'; const bgCard = '#ffffff'; const bg2 = '#E6F0FF'; const text = '#0A2540'; const muted = '#4A6A9A'; const border = '#BFD6FF'

  const safety = usePassengerSafety(profile)
  const search = usePlaceSearch(location)
  const estimate = useFareEstimate()

  const ride = usePassengerRide(profile, estimate.route, () => {
    search.clear()
    estimate.clear()
    setShowChat(false)
    setSheetSnap(25)
    setPinned(false)
    search.setPinTarget('pickup')
  })

  const rideStatus = ride.rideStatus
  const paymentMethod = ride.ride?.payment_method || 'cash'
  const displayPrice = estimate.price
  const selectedCategoryLabel = CATEGORIES.find(c => c.id === normalizeCategory(selectedCat))?.name || 'Buddy Plus'
  const receiptRide = ride.receiptRide

  // ===== FIXED: DISPLAY ROUTE = live ride route OR estimate route OR straight fallback =====
  // FIXED: Was returning 2-point fallback as if it was real. Now: ignore <10 point routes,
  // fall through to straight pickup->dropoff, so PassengerTomTomMap can re-fetch live TomTom route.
  const displayRoute = useMemo(() => {
    // 1. Live ride route first - ONLY if real road route (>=10 points)
    const live = toRouteFeature((ride as any).passengerMapRoute)
    if (live && live.geometry?.coordinates?.length >= 10) return live
    // 2. Estimate route (when user taps Estimate, before requesting) - ONLY if real road route (>=10 points)
    const est = toRouteFeature((estimate as any).route)
    if (est && est.geometry?.coordinates?.length >= 10) return est
    // 3. Straight fallback: pickup -> dropoff, so map is never empty when both coords exist
    // PassengerTomTomMap will see 2 points and re-fetch live TomTom route once.
    const p = search.pickupCoords ? toLngLat(search.pickupCoords) : null
    const d = search.dropoffCoords ? toLngLat(search.dropoffCoords) : null
    if (p && d && (p[0] !== d[0] || p[1] !== d[1])) return straightFeature(p, d)
    return undefined
  }, [(ride as any).passengerMapRoute, (estimate as any).route, search.pickupCoords, search.dropoffCoords])

  // FIXED: route color logic - keep original, but ensure estimate shows solid blue
  const displayRouteColor = (ride as any).passengerMapRoute ? ride.passengerMapRouteColor : BLUE
  const displayRouteDashed = (ride as any).passengerMapRoute ? ride.passengerMapRouteDashed : false

  useEffect(() => {
    if (rideStatus === 'searching' || rideStatus === 'finding') setSheetSnap(25)
    else if (['driver_assigned', 'accepted', 'driver_arriving'].includes(rideStatus)) setSheetSnap(50)
    else if (['arrived', 'passenger_in', 'i_have_arrived'].includes(rideStatus)) setSheetSnap(80)
    else if (['on_trip', 'driving_to_destination', 'picked_up', 'in_progress', 'en_route'].includes(rideStatus)) setSheetSnap(50)
    else if (rideStatus === 'completed') setSheetSnap(90)
    else if (!ride.ride && !receiptRide) setSheetSnap(25)
  }, [rideStatus, ride.ride, receiptRide])

  useEffect(() => {
    try { localStorage.setItem('buddyride-theme', 'light'); document.documentElement.setAttribute('data-theme', 'light'); document.documentElement.classList.remove('ride-app--dark'); document.documentElement.classList.add('ride-app--light'); document.body.style.background = '#E6F0FF'; document.body.style.color = '#0A2540' } catch {}
  }, [])
  useEffect(() => { getSavedPlaces().then(setSaved).catch(e => estimate.setRideError(`Could not load saved locations: ${errMsg(e)}`)) }, [])
  useEffect(() => {
    const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString()
    supabase.from('driver_status').select('*').eq('is_online', true).gt('updated_at', fiveMinAgo).then(({ data }) => { if (data) setNearbyCars(data) })
    const ch = createRealtimeChannel('buddyride-cars-live').on('postgres_changes', { event: '*', schema: 'public', table: 'driver_status' }, (payload) => {
      const car = payload.new as any; if (!car) return
      if (car.updated_at && new Date(car.updated_at).getTime() < Date.now() - 5 * 60 * 1000) { setNearbyCars(p => p.filter(c => c.driver_id !== car.driver_id)); return }
      if (car.is_online) setNearbyCars(p => { const ex = p.find(c => c.driver_id === car.driver_id); return ex ? p.map(c => c.driver_id === car.driver_id ? car : c) : [...p, car] })
      else setNearbyCars(p => p.filter(c => c.driver_id !== car.driver_id))
    }).subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [])

  useEffect(() => {
    if (estimate.serviceZonesLoaded && estimate.serviceZones.length && !mapCenter && !userPinnedRef.current) {
      const z = estimate.serviceZones.find(z => Number.isFinite(z.latitude) && Number.isFinite(z.longitude))
      if (z) setMapCenter([z.longitude, z.latitude])
    }
  }, [estimate.serviceZonesLoaded, estimate.serviceZones, mapCenter])

  useEffect(() => {
    if (!('geolocation' in navigator)) { estimate.setRideError('Location is not available in this browser. Search for a pickup location to continue.'); return }
    navigator.geolocation.getCurrentPosition(async pos => {
      const p: [number, number] = [pos.coords.longitude, pos.coords.latitude]
      setGpsAccuracy(pos.coords.accuracy ?? null); setLocation(p)
      if (!userPinnedRef.current) setMapCenter(p)
      if (!userPinnedRef.current) search.setPickupCoords(p)
      if (!userPinnedRef.current) {
        try { const real = cleanAddress(await reverseTomTom(p)); search.setPickup(real) } catch { search.setPickup('Current location') }
      }
    }, e => estimate.setRideError(`Could not access your location: ${errMsg(e)}`), { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.id])

  async function saveCurrentPlace(which: 'pickup' | 'dropoff') {
    const raw = which === 'pickup' ? search.pickup : search.dropoff
    const address = cleanAddress(raw)
    const coords = which === 'pickup' ? search.pickupCoords : search.dropoffCoords
    if (!address.trim()) { estimate.setRideError('Enter address first'); setSheetSnap(50); return }
    let final = coords
    if (!final) { final = await geocodeAddress(address) }
    if (!final) { estimate.setRideError('Could not locate that address'); setSheetSnap(50); return }
    const label = window.prompt('Save as: Home, Work, Other') as any
    if (!label || !['Home', 'Work', 'Other'].includes(label)) return
    try { await addSavedPlace(label, address, final); setSaved(await getSavedPlaces()); estimate.setRideError(`${label} saved!`) } catch (e: any) { estimate.setRideError('Save failed: ' + errMsg(e)); setSheetSnap(50) }
  }
  function useSavedPlace(p: SavedPlace) {
    const clean = cleanAddress(p.address)
    search.setDropoff(clean); search.setDropoffCoords(p.coords as any); setMapCenter(p.coords as any); setPinned(true); search.setPinTarget('dropoff'); estimate.resetEstimate()
  }
  async function useMyLocation() {
    if (!navigator.geolocation) { estimate.setRideError('Location is not available in this browser.'); return }
    navigator.geolocation.getCurrentPosition(async pos => {
      const p: [number, number] = [pos.coords.longitude, pos.coords.latitude]
      setGpsAccuracy(pos.coords.accuracy ?? null); estimate.setFareQuote(null); setLocation(p); setMapCenter(p); setPinned(false); search.setPickupCoords(p); estimate.resetEstimate(); search.setPinTarget('pickup'); setSheetSnap(25)
      try { const raw = await reverseTomTom(p); search.setPickup(cleanAddress(raw)); estimate.setRideError('') } catch { search.setPickup('Current location') }
    }, e => estimate.setRideError('Could not access your location: ' + errMsg(e)), { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 })
  }
  async function requestFromCurrentLocation() {
    if (loading || ride.ride) return
    if (userPinnedRef.current && search.pickupCoords) {
      const destText = search.dropoffRef.current; const destCoords = search.dropoffCoordsRef.current
      if (destText.trim() && destCoords) { setSheetSnap(50); setTimeout(() => { setLoading(false); void doCreateRide() }, 400) }
      else { setSheetSnap(50); estimate.setRideError('Now type your destination, then tap this button again to send.'); document.querySelector<HTMLInputElement>('input[placeholder="Where to?"]')?.focus() }
      return
    }
    if (!navigator.geolocation) { estimate.setRideError('Location is not available in this browser.'); return }
    setLoading(true); estimate.setRideError('')
    navigator.geolocation.getCurrentPosition(async pos => {
      const p: [number, number] = [pos.coords.longitude, pos.coords.latitude]
      setGpsAccuracy(pos.coords.accuracy ?? null); setLocation(p); setMapCenter(p); search.setPickupCoords(p); search.setPinTarget('dropoff')
      try { const raw = await reverseTomTom(p); search.setPickup(cleanAddress(raw)) } catch { search.setPickup('Current location') }
      const destText = search.dropoffRef.current; const destCoords = search.dropoffCoordsRef.current
      if (destText.trim() && destCoords) { setSheetSnap(50); setTimeout(() => { setLoading(false); void doCreateRide() }, 400) }
      else { setLoading(false); setSheetSnap(50); estimate.setRideError(destText.trim() ? 'Tap your destination from suggestions, then tap this button again to send.' : 'Now type your destination, then tap this button again to send.'); document.querySelector<HTMLInputElement>('input[placeholder="Where to?"]')?.focus() }
    }, e => { setLoading(false); estimate.setRideError('Could not access your location: ' + errMsg(e)) }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 })
  }
  async function doCreateRide() {
    const { pCoords, dCoords } = await search.ensureCoords()
    if (!pCoords || !dCoords) { estimate.setRideError('Choose valid locations'); return }
    await ride.createRide({
      pCoords, dCoords, pickup: search.pickup, dropoff: search.dropoff,
      fareQuote: estimate.fareQuote, selectedCat, selectedPaymentMethod,
      checkServiceArea: estimate.checkServiceArea,
      setDistance: estimate.setDistance, setDuration: estimate.setDuration, setPrice: estimate.setPrice,
      setRoute: estimate.setRoute, setFareQuote: estimate.setFareQuote,
    })
    setSheetSnap(50)
  }
  async function handleRequestRide() {
    await ride.requestRide(search.pickup, search.dropoff, safety.verificationLoaded, doCreateRide)
    setSheetSnap(50)
  }
  async function handleCalculateEstimate() {
    const { pCoords, dCoords } = await search.ensureCoords()
    if (pCoords) search.setPickupCoords(pCoords)
    if (dCoords) search.setDropoffCoords(dCoords)
    await estimate.calculateEstimate(pCoords, dCoords, search.pickup, search.dropoff, selectedCat)
    setSheetSnap(50)
  }
  async function sendPassengerSos() {
    if (!window.confirm('Send SOS? Share your live location with BuddyRide Support?')) return
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) throw new Error('Please log in again')
      const coords = ride.liveDriverLocation?.coordinates || location
      const { error } = await supabase.from('sos_reports').insert({ user_id: user.id, ride_id: ride.ride?.id || null, message: 'Passenger SOS', status: 'open', type: 'passenger_sos', latitude: coords?.[1] ?? null, longitude: coords?.[0] ?? null } as any)
      if (error) throw error
      window.alert('SOS sent - Support + driver notified. Stay safe.')
    } catch (e) { window.alert('SOS failed: ' + errMsg(e)) }
  }

  const sugStyle = { position: 'absolute' as const, top: '52px', left: 0, right: 0, zIndex: 99999, background: 'white', border: '1px solid #ddd', borderRadius: '12px', maxHeight: '220px', overflowY: 'auto' as const, boxShadow: '0 12px 32px rgba(0,0,0,0.25)' }
  const sugItemStyle = { padding: '12px 14px', borderBottom: '1px solid #eee', cursor: 'pointer', fontSize: '14px', color: 'black' }
  const rideError = estimate.rideError || ride.rideError

  const canListenToMapMove = !ride.ride && !ride.completedRide && !ride.completedReceipt && !estimate.route && !ride.passengerMapRoute
  const handleMapMove = (center: any) => {
    setPinned(true)
    setMapCenter(center)
    search.onMapMove?.(center)
  }

  return <div className="ride-app ride-app--light" style={{ position: 'relative', height: '100dvh', overflow: 'hidden', background: bg, color: text, paddingTop: 'env(safe-area-inset-top)' }}>
    <input ref={safety.galleryInputRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" style={{ display: 'none' }} onChange={e => { const f = e.target.files?.[0] as any; if (f) void safety.handleGalleryFile(f); e.currentTarget.value = '' }} />
    {safety.uploadToast && <div role="alert" style={{ position: 'fixed', left: 16, right: 16, bottom: 24, zIndex: 100002, margin: '0 auto', maxWidth: 480, padding: '12px 16px', borderRadius: 10, background: '#b91c1c', color: 'white', fontWeight: 700 }}>Upload failed: {safety.uploadToast}</div>}
    {safety.showSafetyModal && <PassengerSafetyModal dark={false} avatarUrl={safety.safetyProfile.selfie_url} idDocumentUrl={safety.safetyProfile.id_document_url} idNumber={safety.safetyIdNumber} loading={safety.loading} uploading={safety.verificationUploadType !== null} error={safety.verificationError} onIdNumberChange={safety.setSafetyIdNumber} onOpenCamera={type => safety.openCameraFor(type)} onSubmit={e => { void safety.verifyAndRequestRide(e, () => estimate.setRideError('Submitted for approval.')) }} onClose={() => safety.setShowSafetyModal(false)} />}
    {safety.cameraDocument && <div role="dialog" aria-modal="true" style={{ position: 'fixed', inset: 0, zIndex: 100002, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18, background: 'rgba(0,0,0,.88)' }}><section style={{ width: '100%', maxWidth: 480, padding: 16, borderRadius: 18, background: bgCard, color: text }}><h2 style={{ margin: '0 0 12px' }}>{safety.cameraDocument.action}</h2><video ref={safety.cameraVideoRef} autoPlay playsInline muted style={{ display: 'block', width: '100%', maxHeight: '60vh', borderRadius: 12, background: '#111', objectFit: 'cover' }} />{safety.cameraError && <p role="alert" style={{ color: '#dc2626', fontSize: 13 }}>{safety.cameraError}</p>}<div style={{ display: 'grid', gap: 10, marginTop: 12 }}><div style={{ display: 'flex', gap: 10 }}><button type="button" onClick={safety.closeVerificationCamera} style={{ flex: 1, padding: 13, borderRadius: 12, border: '1px solid ' + border, background: bg2, color: text }}>Cancel</button><button type="button" onClick={() => void safety.captureVerificationPhoto()} disabled={!safety.cameraReady} style={{ flex: 1, padding: 13, borderRadius: 12, border: 'none', background: safety.cameraReady ? BLUE : BLUE_DARK, color: 'white', fontWeight: 700 }}>Capture</button></div><button type="button" onClick={() => { safety.galleryDocRef.current = safety.cameraDocument; safety.galleryInputRef.current?.click() }} style={{ width: '100%', padding: 13, borderRadius: 12, border: `2px solid ${BLUE}`, background: bgCard, color: BLUE, fontWeight: 800 }}>🖼️ Choose from Gallery instead</button></div></section></div>}
    {estimate.outOfService && <div style={{ position: 'fixed', inset: 0, zIndex: 100003, background: bg, display: 'grid', placeItems: 'center', padding: 24, textAlign: 'center' }}><div><div style={{ fontSize: 80 }}>😭</div><h2 style={{ color: text }}>Out Of Service Area</h2><p style={{ color: muted, lineHeight: 1.6 }}>Apologies! We are currently not serving in <strong style={{ color: BLUE }}>{estimate.outOfServicePlace}</strong>. Our services are only available in <span style={{ color: BLUE, fontWeight: 700 }}>Polokwane, Tzaneen, Giyani, Thohoyandou, Mankweng, Seshego, Mokopane, Makhado, Lebowakgomo, Limpopo.</span></p><button onClick={() => { estimate.setOutOfService(false); search.setDropoff(''); search.setDropoffCoords(null); estimate.setPrice(null) }} style={{ width: '100%', marginTop: 12, background: BLUE, color: '#fff', border: 0, borderRadius: 12, padding: 14, fontWeight: 800 }}>Try other Location</button><button onClick={() => estimate.setOutOfService(false)} style={{ width: '100%', marginTop: 8, background: bg2, color: text, border: '1px solid ' + border, borderRadius: 12, padding: 14, fontWeight: 700 }}>Back to Home</button></div></div>}
    {ride.ride && rideStatus === 'searching' && <div style={{ position: 'fixed', inset: 0, zIndex: 9998, background: bg, display: 'grid', placeItems: 'start center', paddingTop: 'calc(env(safe-area-inset-top) + 12px)' }}><div style={{ width: '100%', maxWidth: 480, padding: 16 }}><div style={{ height: 220, display: 'grid', placeItems: 'center', background: bg2, borderRadius: 20, border: '1px solid ' + border }}><div style={{ width: 140, height: 140, borderRadius: 70, background: 'rgba(0,102,255,0.15)', animation: 'bro-pulse 1.8s infinite', display: 'grid', placeItems: 'center' }}><div style={{ width: 60, height: 60, borderRadius: 30, background: BLUE, display: 'grid', placeItems: 'center', fontSize: 24 }}>📍</div></div></div><h3 style={{ margin: '16px 0 4px', color: text }}>Finding nearest Buddy — {selectedCategoryLabel}</h3><p style={{ margin: '0 0 12px', color: muted, fontSize: 13 }}>Searching... 0:{String(ride.searchSec).padStart(2, '0')}</p><div style={{ background: bgCard, border: '1px solid ' + border, borderRadius: 12, padding: 12, display: 'grid', gap: 8, fontSize: 13, color: text }}><div>● Pickup: <strong>{ride.ride.pickup_address}</strong></div><div>● Destination: <strong>{ride.ride.dropoff_address}</strong></div><div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: muted }}>{paymentMethod === 'card' ? 'Card' : 'Cash'} - Fixed Fare</span><strong>R {ride.ride.fare}</strong></div></div>{rideError && <p role="alert" style={{ color: '#b91c1c', fontSize: 13 }}>{rideError}</p>}<button disabled={ride.cancellingRide} onClick={ride.requestRideCancellation} style={{ width: '100%', marginTop: 16, background: 'none', border: 0, color: '#dc2626', fontWeight: 800, opacity: ride.cancellingRide ? 0.6 : 1 }}>{ride.cancellingRide ? 'Cancelling…' : 'Cancel ride'}</button></div><style>{'@keyframes bro-pulse{0%{transform:scale(1)}50%{transform:scale(1.15)}100%{transform:scale(1)}}'}</style></div>}
    <header className="ride-header" style={{ zIndex: 100, display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px', background: BLUE, color: 'white', borderBottom: '1px solid ' + BLUE, minHeight: 56, position: 'relative' }}>
      <PassengerNavigationMenu profile={profile} theme={theme} onThemeChange={() => {}} onSignOut={() => { void supabase.auth.signOut() }} verificationStatus={safety.verificationStatus} verificationRejectionReason={safety.verificationRejectionReason} onReuploadVerification={() => { safety.setVerificationError(''); safety.setShowSafetyModal(true) }} />
      <div style={{ flex: 1, minWidth: 0, display: 'grid', gap: 1 }}><strong style={{ fontSize: 16, fontWeight: 800, letterSpacing: '-0.2px', lineHeight: 1.1, color: 'white' }}>BuddyRide</strong><span style={{ fontSize: 12, fontWeight: 600, color: '#DBEAFE', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{formatDisplayName(profile.full_name)} {safety.isVerified && <span style={{ color: '#A7F3D0' }}>● Verified</span>}</span></div>
      <button type="button" onClick={() => void sendPassengerSos()} style={{ height: 36, padding: '0 14px', borderRadius: 20, background: '#dc2626', color: 'white', border: 0, fontWeight: 900, fontSize: 13 }}>SOS</button>
    </header>
    {ride.cancelledRide && <div role="dialog" aria-modal="true" style={{ position: 'fixed', inset: 0, zIndex: 200000, display: 'grid', placeItems: 'center', padding: 24, background: 'rgba(10,37,64,0.6)', color: text, textAlign: 'center' }}><section style={{ width: '100%', maxWidth: 420, padding: 24, borderRadius: 22, background: bgCard, border: '1px solid ' + border }}><div style={{ fontSize: 54, marginBottom: 8 }}>✕</div><h1 style={{ margin: '0 0 8px', fontSize: 26, color: text }}>Trip Cancelled</h1><p style={{ margin: '0 0 20px', color: muted }}>{ride.cancelledRide.cancelled_by === 'driver' ? 'Driver cancelled' : ride.cancelledRide.cancelled_by === 'admin' ? 'BuddyRide cancelled' : 'You cancelled'}{(ride.cancelledRide.cancelled_reason || (ride.cancelledRide as any).cancel_reason) ? ` • ${ride.cancelledRide.cancelled_reason || (ride.cancelledRide as any).cancel_reason}` : ''}</p><button type="button" onClick={() => { ride.setCancelledRide(null); ride.clearActiveRideState() }} style={{ width: '100%', minHeight: 50, border: 0, borderRadius: 14, background: BLUE, color: 'white', fontWeight: 800, fontSize: 16 }}>Book a new ride</button></section></div>}
    {ride.showCancelConfirmation && ride.ride && <div role="dialog" aria-modal="true" style={{ position: 'fixed', inset: 0, zIndex: 120000, display: 'grid', placeItems: 'center', padding: 20, background: 'rgba(10,37,64,0.6)' }}><section style={{ width: '100%', maxWidth: 400, padding: 22, borderRadius: 20, background: bgCard, color: text, border: '1px solid ' + border }}><h2 style={{ margin: '0 0 10px', fontSize: 20, color: text }}>Cancel this ride?</h2><p style={{ margin: '0 0 20px', color: muted }}>{['accepted', 'arrived', 'driver_arrived'].includes(rideStatus) ? 'Driver is on the way. Cancel anyway?' : 'Your ride has been searching for 3 minutes. Cancel anyway?'}</p><div style={{ display: 'flex', gap: 10 }}><button type="button" disabled={ride.cancellingRide} onClick={() => { ride.setShowCancelConfirmation(false); void ride.cancelRide() }} style={{ flex: 1, minHeight: 48, border: 0, borderRadius: 12, background: '#dc2626', color: 'white', fontWeight: 800 }}>{ride.cancellingRide ? 'Cancelling…' : 'Yes, Cancel'}</button><button type="button" disabled={ride.cancellingRide} onClick={() => ride.setShowCancelConfirmation(false)} style={{ flex: 1, minHeight: 48, border: '1px solid ' + border, borderRadius: 12, background: bg2, color: text, fontWeight: 800 }}>Keep ride</button></div></section></div>}
    <div style={{ position: 'absolute', inset: '0 0 0 0', top: 'calc(env(safe-area-inset-top) + 56px)', bottom: 0, zIndex: 1 }}>
      <Suspense fallback={<div style={{ width: '100%', height: '100%', background: bg2 }} />}>
        {/* FIXED: was route={ride.passengerMapRoute} — now route={displayRoute} so Estimate shows line too */}
        {/* BOLT FIX: showPickupPin={false} — Home already renders the ONE centre pin below. Map must NOT render a 2nd pin. */}
        <PassengerTomTomMap center={mapCenter} route={displayRoute} routeColor={displayRouteColor} routeDashed={displayRouteDashed} fitRoute={!displayRouteDashed && !ride.ride} pickupLocation={ride.ride && ['searching', 'accepted', 'driver_assigned', 'driver_arriving'].includes(rideStatus) ? ride.pickupLocation : undefined} driverLocation={ride.ride && rideStatus !== 'searching' ? ride.liveDriverLocation?.coordinates : undefined} accuracy={gpsAccuracy} availableCars={!ride.ride && !ride.completedRide && !ride.completedReceipt ? nearbyCars : []} theme={theme} showPickupPin={false} onMapMove={canListenToMapMove ? handleMapMove : undefined} />
      </Suspense>
      {/* BOLT FIX: Only ONE pin — Home's pin. Hide it when route is shown, so pin + blue line never show together. */}
      {!ride.ride && !ride.completedRide && !ride.completedReceipt && !displayRoute && (<><div aria-hidden="true" style={{ position: 'absolute', left: '50%', top: '50%', zIndex: 300, transform: `translate(-50%, -100%) translateY(${search.isMapMoving ? -8 : 0})`, fontSize: '34px', lineHeight: 1, pointerEvents: 'none', transition: 'transform 0.15s' }}>📍</div>{sheetSnap === 25 && <div style={{ position: 'absolute', left: '50%', top: 'calc(50% + 8px)', transform: 'translateX(-50%)', zIndex: 300, pointerEvents: 'none', background: BLUE, color: 'white', fontSize: 10, fontWeight: 800, padding: '3px 8px', borderRadius: 999, whiteSpace: 'nowrap' }}>{search.pinTarget === 'pickup' ? 'PICKUP PIN - drag map to set pickup' : 'DROP-OFF PIN - drag map'}</div>}</>)}
      <button aria-label="Center map on my location" onClick={useMyLocation} style={{ position: 'absolute', right: '16px', bottom: '100px', zIndex: 400, width: '48px', height: '48px', borderRadius: '24px', background: BLUE, color: 'white', border: 'none', fontSize: '22px', boxShadow: '0 4px 12px rgba(0,102,255,.4)' }}>📍</button>
    </div>
    <div style={{ position: 'absolute', inset: 'auto 0 0', height: '90dvh', zIndex: 60, pointerEvents: 'none' }}>
      <BottomSheet snapPoint={sheetSnap} onSnapChange={setSheetSnap} theme={theme} fitToSnap>
        {!ride.ride && !ride.completedRide && !ride.completedReceipt && (<>
          <div style={{ display: 'grid', gap: 4, margin: '-16px -16px 12px', padding: '16px', background: BLUE, borderRadius: '16px 16px 0 0' }}><h2 style={{ margin: 0, fontSize: 21, fontWeight: 800, color: 'white' }}>Where are you going?</h2><span style={{ fontSize: 13, color: '#DBEAFE', fontWeight: 500 }}>Hi {firstName(profile.full_name)} {safety.isVerified ? <span style={{ color: '#A7F3D0', fontWeight: 700 }}>● Verified</span> : <span>• Ready to ride — Drag map to set pickup</span>}</span></div>
          {saved.length > 0 && (<div style={{ display: 'flex', gap: 8, overflowX: 'auto', marginBottom: 10, paddingBottom: 2 }}>{saved.map(p => (<div key={p.id} style={{ display: 'flex', alignItems: 'center', background: BLUE_LIGHT, border: '1px solid #BFD6FF', borderRadius: 999, padding: '6px 6px 6px 10px', whiteSpace: 'nowrap' }}><button onClick={() => useSavedPlace(p)} style={{ background: 'none', border: 'none', color: BLUE, fontWeight: 800, fontSize: 13 }}>{p.label === 'Home' ? '🏠' : p.label === 'Work' ? '💼' : '⭐'} {p.label}</button><button onClick={async () => { if (confirm(`Delete ${p.label}?`)) { await deleteSavedPlace(p.id); setSaved(await getSavedPlaces()) } }} style={{ background: 'none', border: 'none', color: muted, fontSize: 12, marginLeft: 4 }}>✕</button></div>))}</div>)}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <button onClick={() => void requestFromCurrentLocation()} disabled={loading} style={{ width: '100%', padding: 14, borderRadius: 16, border: `1px solid ${BLUE_DARK}`, background: loading ? BLUE_DARK : BLUE, color: 'white', fontWeight: 800, fontSize: 14, boxShadow: '0 4px 12px rgba(0,102,255,.3)' }}>{loading ? '⏳ Getting GPS & Sending...' : '📍 Tap to Send — Request from Current Location'}</button>
            <div style={{ textAlign: 'center', fontSize: 11, color: muted, marginTop: -4 }}>If destination is already typed, this sends instantly. If not, it sets your GPS as Pickup.</div>
            <div style={{ position: 'relative' }}><div style={{ position: 'absolute', left: 14, top: 13, zIndex: 2, fontSize: 14 }}>🟢</div><input value={search.pickup} onFocus={() => { search.setPinTarget('pickup'); setSheetSnap(25) }} onChange={e => search.onPickupChange(e.target.value, () => estimate.resetEstimate())} placeholder="Pickup location" style={{ width: '100%', height: 48, padding: '14px 14px 14px 38px', borderRadius: '16px', border: '1px solid ' + border, background: bgCard, color: text, boxSizing: 'border-box', fontSize: 14, fontWeight: 600 }} />{search.showPickupSug && <div style={sugStyle}>{search.pickupSuggestions.map((s, i) => (<div key={i} onClick={() => { const r = search.selectPickupSuggestion(s); setMapCenter(r.coords); setPinned(true); estimate.resetEstimate(); setSheetSnap(50) }} style={sugItemStyle}>📍 {s.place_name}</div>))}</div>}</div>
            <div style={{ position: 'relative' }}><div style={{ position: 'absolute', left: 14, top: 13, zIndex: 2, fontSize: 14 }}>🔴</div><input value={search.dropoff} onFocus={() => { search.setPinTarget('dropoff'); setSheetSnap(50) }} onChange={e => search.onDropoffChange(e.target.value, () => estimate.resetEstimate())} placeholder="Where to?" style={{ width: '100%', height: 48, padding: '14px 14px 14px 38px', borderRadius: '16px', border: '1px solid ' + border, background: bgCard, color: text, boxSizing: 'border-box', fontSize: 14, fontWeight: 600 }} />{search.showDropoffSug && <div style={sugStyle}>{search.dropoffSuggestions.map((s, i) => (<div key={i} onClick={() => { const r = search.selectDropoffSuggestion(s); setMapCenter(r.coords); setPinned(true); estimate.resetEstimate(); setSheetSnap(50); if (!estimate.checkServiceArea(r.address, r.coords)) return }} style={sugItemStyle}>📍 {s.place_name}</div>))}</div>}</div>
            <div style={{ display: 'flex', gap: 8 }}><button onClick={() => saveCurrentPlace('pickup')} style={{ fontSize: 12, fontWeight: 700, color: BLUE, background: 'none', border: 'none' }}>⭐ Save Pickup</button><button onClick={() => saveCurrentPlace('dropoff')} style={{ fontSize: 12, fontWeight: 700, color: BLUE, background: 'none', border: 'none' }}>⭐ Save Destination</button></div>
            <div><h3 style={{ margin: '8px 0 8px', fontSize: 15, fontWeight: 800, color: text }}>Choose a ride</h3><div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: 4 }}>{CATEGORIES.map(cat => { const isSel = selectedCat === cat.id; return <button key={cat.id} onClick={() => { setSelectedCat(cat.id); estimate.resetEstimate() }} style={{ minWidth: '120px', padding: '12px 10px', borderRadius: '16px', border: isSel ? `2px solid ${BLUE}` : '1px solid ' + border, background: isSel ? BLUE : bgCard, color: isSel ? 'white' : text, textAlign: 'left' }}><div style={{ fontSize: '22px' }}>{cat.icon}</div><div style={{ fontWeight: '800', fontSize: '13px', marginTop: 6 }}>{cat.name}</div><div style={{ fontSize: '11px', color: isSel ? 'rgba(255,255,255,0.85)' : muted }}>{cat.seats} • {cat.desc}</div>{isSel && estimate.showEstimate && displayPrice !== null && <div style={{ fontWeight: '900', color: 'white', fontSize: '13px', marginTop: 4 }}>R {displayPrice}</div>}</button> })}</div></div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button type="button" onClick={() => setSelectedPaymentMethod('cash')} style={{ padding: 12, borderRadius: 14, border: selectedPaymentMethod === 'cash' ? `2px solid ${BLUE}` : `1px solid ${border}`, background: selectedPaymentMethod === 'cash' ? BLUE : bgCard, color: selectedPaymentMethod === 'cash' ? 'white' : text, fontWeight: 800 }}>💵 Cash</button>
              <button type="button" onClick={() => setSelectedPaymentMethod('card')} style={{ padding: 12, borderRadius: 14, border: selectedPaymentMethod === 'card' ? `2px solid ${BLUE}` : `1px solid ${border}`, background: selectedPaymentMethod === 'card' ? BLUE : bgCard, color: selectedPaymentMethod === 'card' ? 'white' : text, fontWeight: 800 }}>💳 Card</button>
            </div>
            {estimate.showEstimate && displayPrice !== null && (<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 16, background: BLUE_LIGHT, borderRadius: 14, padding: 12, border: '1px solid #BFD6FF' }}><div style={{ textAlign: 'center' }}><div style={{ fontWeight: 900, fontSize: 22, color: BLUE }}>R {displayPrice}</div><div style={{ fontSize: 11, color: muted }}>Fixed Fare • {selectedCategoryLabel} • {selectedPaymentMethod === 'card' ? 'Card' : 'Cash'} • No negotiation</div></div></div>)}
            {rideError && <p role="alert" style={{ margin: 0, color: '#b91c1c', fontSize: 13, background: '#fee', padding: 8, borderRadius: 8 }}>{rideError}</p>}
            <div style={{ position: 'sticky', bottom: 0, zIndex: 2, display: 'flex', gap: '10px', padding: '10px 0 calc(10px + env(safe-area-inset-bottom))', background: bgCard, borderTop: '1px solid ' + border }}><button onClick={handleCalculateEstimate} style={{ flex: 1, minHeight: '52px', padding: '14px', borderRadius: '16px', border: '1px solid ' + BLUE, background: BLUE, color: 'white', fontWeight: 800 }}>Estimate</button><button onClick={() => { void handleRequestRide() }} disabled={loading || ride.loading} style={{ flex: 1.5, minHeight: '52px', padding: '14px', borderRadius: '16px', border: 'none', background: (loading || ride.loading) ? BLUE_DARK : BLUE, color: 'white', fontWeight: 800, fontSize: 15, boxShadow: '0 4px 12px rgba(0,102,255,.3)' }}>{(loading || ride.loading) ? 'Finding…' : displayPrice ? `Request — R${displayPrice}` : 'Request Ride'}</button></div>
            {estimate.showEstimate && estimate.distance !== null && displayPrice !== null && (<div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 14px', borderRadius: '12px', background: bgCard, border: '1px solid ' + border, fontSize: 13, color: text }}><span>{estimate.distance.toFixed(1)} km • {estimate.duration} min</span><span style={{ fontWeight: 'bold' }}>R {displayPrice.toFixed(0)} • {selectedCategoryLabel}</span></div>)}
            <p style={{ fontSize: 11, color: muted, textAlign: 'center', margin: 0 }}>Cash or card is paid directly to your driver • POPIA: Trip data kept 6 months</p>
          </div>
        </>)}
        {ride.ride && rideStatus !== 'searching' && (
          <div style={{ padding: 16 }}>
            <h3 style={{ margin: '0 0 6px', color: text }}>{ride.ride.status} • {CATEGORIES.find(c => c.id === normalizeCategory(ride.ride.ride_category || (ride.ride as any).ride_type))?.name || selectedCategoryLabel}</h3>
            <p style={{ margin: '0 0 8px', color: muted, fontSize: 14 }}>R {ride.ride.fare} • {ride.ride.payment_method} • {ride.ride.distance_km?.toFixed(1)} km</p>
            <p style={{ margin: 0, fontSize: 13, color: text }}>From: {ride.ride.pickup_address}</p>
            <p style={{ margin: '0 0 12px', fontSize: 13, color: text }}>To: {ride.ride.dropoff_address}</p>
            {rideError && <p role="alert" style={{ color: '#b91c1c', fontSize: 13 }}>{rideError}</p>}
            {ride.pickupDistanceRemaining !== null && (<p style={{ margin: '0 0 12px', color: BLUE, fontWeight: 800, fontSize: 13 }}>Driver about {ride.pickupDistanceRemaining.toFixed(1)} km away • approximately {Math.max(1, Math.ceil(ride.pickupDistanceRemaining / 30 * 60))} min</p>)}
            {rideStatus === 'in_progress' && ride.routeRemaining && (<p style={{ margin: '0 0 12px', color: BLUE, fontWeight: 800, fontSize: 13 }}>Approximately {ride.routeRemaining.distanceKm.toFixed(1)} km • {Math.max(1, Math.ceil(ride.routeRemaining.durationMin))} min remaining</p>)}
            {ride.driverProfile && (<div style={{ display: 'flex', gap: 12, background: BLUE_LIGHT, padding: 12, borderRadius: 16, marginBottom: 12, alignItems: 'center', border: '1px solid ' + border }}><div style={{ width: 48, height: 48, borderRadius: 24, background: BLUE, color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 900, fontSize: 20 }}>{ride.driverProfile.full_name?.[0] || 'D'}</div><div style={{ flex: 1 }}><div style={{ fontWeight: 900, color: text }}>{ride.driverProfile.full_name}{ride.driverProfile.rating != null ? ` • ${Number(ride.driverProfile.rating).toFixed(1)}★` : ' • New driver'}</div><div style={{ fontSize: 12, color: muted }}>{(ride.driverProfile as any).car_color} {(ride.driverProfile as any).car_model || (ride.driverProfile as any).car_make} • {(ride.driverProfile as any).car_plate || (ride.driverProfile as any).license_plate}</div></div><button onClick={() => setShowChat(true)} style={{ width: 44, height: 44, borderRadius: 22, background: BLUE, border: 'none', fontSize: 20, color: 'white' }}>💬</button></div>)}
            <div style={{ display: 'flex', gap: 8, marginTop: 12 }}><button onClick={() => setShowChat(true)} style={{ flex: 1, minHeight: 44, padding: 12, borderRadius: 12, border: '1px solid ' + border, background: bgCard, color: text, fontWeight: 'bold' }}>💬 Chat</button>{['accepted', 'arrived'].includes(rideStatus) && <button disabled={ride.cancellingRide} onClick={ride.requestRideCancellation} style={{ flex: 1, minHeight: 44, padding: 12, background: '#dc2626', color: 'white', borderRadius: 12, border: 'none', fontWeight: 'bold', opacity: ride.cancellingRide ? 0.6 : 1 }}>{ride.cancellingRide ? 'Cancelling…' : 'Cancel'}</button>}</div>
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}><button onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(`Track my BuddyRide ${ride.ride.id} ${ride.ride.pickup_address} → ${ride.ride.dropoff_address}`)}`, '_blank')} style={{ flex: 1, minHeight: 44, padding: 10, borderRadius: 10, background: '#EFF6FF', color: BLUE, border: '1px solid #BFD6FF', fontWeight: 700, fontSize: 12 }}>📤 Share Trip</button><button onClick={() => { const report = prompt('Report driver / trip?'); if (report) supabase.from('complaints').insert({ ride_id: ride.ride.id, passenger_id: profile.id, driver_id: ride.ride.driver_id, reason: report }).then(({ error }) => { if (error) alert(error.message); else alert('Report sent to BuddyRide Support') }) }} style={{ flex: 1, minHeight: 44, padding: 10, borderRadius: 10, background: '#F8FAFF', border: `1px solid ${border}`, fontWeight: 700, fontSize: 12 }}>⚠️ Report</button></div>
            <p style={{ fontSize: 11, color: muted, textAlign: 'center', marginTop: 8 }}>Receipt auto on Complete • POPIA 6 months • SOS in header</p>
          </div>
        )}
        {receiptRide && (
          <div style={{ padding: 16, textAlign: 'center' }}>
            <div style={{ fontSize: 48 }}>✅</div>
            <h2 style={{ margin: '8px 0', color: text }}>Trip Completed!</h2>
            <h1 style={{ color: BLUE, margin: '4px 0' }}>R {receiptRide.fare}</h1>
            <p style={{ color: muted }}>🧾 Receipt: R {receiptRide.fare} • {receiptRide.payment_method || paymentMethod} • {receiptRide.pickup_address} → {receiptRide.dropoff_address}</p>
            {ride.ratingStatus === 'checking' && <p role="status" style={{ color: muted }}>Checking your rating…</p>}
            {ride.ratingStatus === 'error' && <p role="alert" style={{ color: '#b91c1c' }}>{ride.ratingCheckError}</p>}
            {(ride.ratingStatus === 'already_rated' || ride.completedReceipt) && <p role="status" style={{ color: muted }}>You already rated this trip.</p>}
            {ride.ratingStatus === 'available' && ride.completedRide && <><p style={{ color: muted }}>Rate your driver</p><div style={{ display: 'flex', gap: 4, justifyContent: 'center', margin: '12px 0' }}>{[1, 2, 3, 4, 5].map(s => (<button key={s} onClick={() => ride.setRating(s)} style={{ minWidth: 44, minHeight: 44, fontSize: 36, background: 'none', border: 'none', color: ride.rating >= s ? BLUE : muted }}>{ride.rating >= s ? '★' : '☆'}</button>))}</div><textarea value={ride.ratingComment} onChange={e => ride.setRatingComment(e.target.value)} placeholder={ride.rating > 0 && ride.rating < 4 ? 'Comment required for ratings below 4 stars' : 'Comment (optional)'} style={{ width: '100%', minHeight: 80, padding: 12, borderRadius: 12, background: bgCard, color: text, boxSizing: 'border-box', border: '1px solid ' + border }} />{rideError && <p role="alert" style={{ color: '#b91c1c', fontSize: 13 }}>{rideError}</p>}<button onClick={() => void ride.finishTrip()} disabled={ride.ratingSubmitting || ride.rating === 0 || (ride.rating < 4 && !ride.ratingComment.trim())} style={{ width: '100%', minHeight: 48, marginTop: 12, padding: 16, borderRadius: 14, background: ride.ratingSubmitting || ride.rating === 0 || (ride.rating < 4 && !ride.ratingComment.trim()) ? '#98A2B3' : BLUE, color: 'white', border: 'none', fontWeight: 'bold' }}>{ride.ratingSubmitting ? 'Submitting…' : ride.rating === 0 ? 'Select Stars' : ride.rating < 4 && !ride.ratingComment.trim() ? 'Add a comment' : 'Submit'}</button></>}
            {(ride.ratingStatus === 'already_rated' || ride.ratingStatus === 'error' || ride.completedReceipt) && <button type="button" onClick={ride.leaveCompletedRide} style={{ width: '100%', minHeight: 48, marginTop: 12, border: 0, borderRadius: 14, background: BLUE, color: 'white', fontWeight: 800 }}>Back to Home</button>}
          </div>
        )}
      </BottomSheet>
    </div>
    {showChat && ride.ride && <div style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'flex-end' }}><div style={{ background: bgCard, width: '100%', borderTopLeftRadius: 32, borderTopRightRadius: 32, height: '75vh', display: 'flex', flexDirection: 'column' }}><div style={{ padding: 16, display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid ' + border }}><b style={{ color: text }}>Chat with Driver</b><button onClick={() => setShowChat(false)} style={{ width: 36, height: 36, borderRadius: 18, border: '1px solid ' + border, background: bg2, color: text }}>✕</button></div><div style={{ flex: 1, overflow: 'hidden' }}><RideChat rideId={ride.ride.id} myId={profile.id} /></div></div></div>}
  </div>
}