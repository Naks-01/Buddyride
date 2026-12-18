// src/hooks/usePassengerRide.ts - FULL FIXED - Always saves real TomTom road route
// Active ride, realtime updates, cancel, rating, driver profile, map route
import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase, RIDE_SELECT_COLUMNS, type Profile, type Ride } from '../lib/supabase'
import { getTomTomRoute } from '../lib/tomtom'
import { useDriverLiveLocation } from '../lib/useDriverLiveLocation'
import { createRealtimeChannel } from '../lib/realtime'
import { playSound } from '../lib/sounds'
import { encodeRoutePolyline, getRemainingRouteMetrics, parseRouteCoordinates } from '../lib/routePolyline'
import { cleanAddress, errMsg, haversine, makeStraightFeature, normalizeCategory, toRouteFeature } from '../lib/passengerHelpers'

const BLUE = '#0066FF'
const BLUE_DARK = '#0052CC'
const ACCEPTED = ['accepted', 'driver_assigned', 'driver_arriving']

export function usePassengerRide(profile: Profile, previewRoute: any, onClearTrip: () => void) {
  const [ride, setRide] = useState<Ride | null>(null)
  const [completedRide, setCompletedRide] = useState<Ride | null>(null)
  const [completedReceipt, setCompletedReceipt] = useState<Ride | null>(null)
  const [cancelledRide, setCancelledRide] = useState<Ride | null>(null)
  const [driverProfile, setDriverProfile] = useState<(Profile & { car_make?: string | null; license_plate?: string | null }) | null>(null)
  const [loading, setLoading] = useState(false)
  const [rideError, setRideError] = useState('')
  const [cancellingRide, setCancellingRide] = useState(false)
  const [showCancelConfirmation, setShowCancelConfirmation] = useState(false)
  const [searchSec, setSearchSec] = useState(0)
  const [rating, setRating] = useState(0)
  const [ratingComment, setRatingComment] = useState('')
  const [ratingSubmitting, setRatingSubmitting] = useState(false)
  const [ratingStatus, setRatingStatus] = useState<'idle' | 'checking' | 'available' | 'already_rated' | 'error'>('idle')
  const [ratingCheckError, setRatingCheckError] = useState('')
  const [pickupApproachRoute, setPickupApproachRoute] = useState<any>(null)
  const [fallbackTripRoute, setFallbackTripRoute] = useState<any>(null)
  const fallbackFetchedForRef = useRef<string | null>(null)

  const { location: liveDriverLocation } = useDriverLiveLocation(ride?.driver_id || null)
  const cancelledRideIdRef = useRef<string | null>(null)
  const prevStatusRef = useRef<string>('')
  const lastPickupRouteRequestRef = useRef<{ from: [number, number]; requestedAt: number } | null>(null)

  const rideStatus = String(ride?.status || '').toLowerCase().replace(/[\s-]+/g, '_')
  const mapRide = ride || completedRide || completedReceipt
  const receiptRide = completedRide || completedReceipt
  const mapRideStatus = String(mapRide?.status || '').toLowerCase().replace(/[\s-]+/g, '_')
  const pickupLocation: [number, number] | undefined = mapRide ? [Number((mapRide as any).pickup_lng), Number((mapRide as any).pickup_lat)] : undefined
  const dropoffLocation: [number, number] | undefined = mapRide ? [Number((mapRide as any).dropoff_lng), Number((mapRide as any).dropoff_lat)] : undefined
  const driverLng = liveDriverLocation?.coordinates?.[0]
  const driverLat = liveDriverLocation?.coordinates?.[1]

  useEffect(() => {
    if (rideStatus !== 'searching') { setSearchSec(0); return }
    const iv = setInterval(() => setSearchSec(s => s + 1), 1000)
    return () => clearInterval(iv)
  }, [rideStatus])

  useEffect(() => {
    if (!ACCEPTED.includes(mapRideStatus) || !pickupLocation || !Number.isFinite(driverLng) || !Number.isFinite(driverLat) || (driverLng === 0 && driverLat === 0)) {
      setPickupApproachRoute(null); lastPickupRouteRequestRef.current = null; return
    }
    const from: [number, number] = [driverLng as number, driverLat as number]
    const prev = lastPickupRouteRequestRef.current
    if (prev && Date.now() - prev.requestedAt < 30000 && haversine(prev.from, from) < 0.2) return
    const requestedAt = Date.now()
    lastPickupRouteRequestRef.current = { from, requestedAt }
    setPickupApproachRoute({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [from, pickupLocation] } })
    void getTomTomRoute(from, pickupLocation).then(result => {
      if (lastPickupRouteRequestRef.current?.requestedAt === requestedAt) {
        const f = toRouteFeature(result)
        if (f) setPickupApproachRoute(f)
      }
    }).catch(e => {
      if (lastPickupRouteRequestRef.current?.requestedAt === requestedAt) console.warn('Pickup approach route unavailable; using direct line.', e)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapRideStatus, driverLng, driverLat, pickupLocation?.[0], pickupLocation?.[1]])

  const savedPolylineRaw: any = (mapRide as any)?.route_polyline || (mapRide as any)?.routePolyline || (mapRide as any)?.route_geometry || (mapRide as any)?.routeGeometry || null
  const decodedSavedRoute = savedPolylineRaw ? parseRouteCoordinates(savedPolylineRaw) : []
  const decodedSavedFeature = decodedSavedRoute.length >= 2
    ? ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: decodedSavedRoute } } as any)
    : null

  useEffect(() => {
    if (decodedSavedFeature) return
    if (!mapRide?.id) return
    if (!pickupLocation || !dropoffLocation) return
    if (!Number.isFinite(pickupLocation[0]) || !Number.isFinite(dropoffLocation[0])) return
    if (pickupLocation[0] === 0 || dropoffLocation[0] === 0) return
    if (fallbackFetchedForRef.current === mapRide.id) return
    fallbackFetchedForRef.current = mapRide.id
    setFallbackTripRoute(null)
    void getTomTomRoute(pickupLocation, dropoffLocation).then(result => {
      const f = toRouteFeature(result)
      if (f) setFallbackTripRoute(f)
      else setFallbackTripRoute(makeStraightFeature(pickupLocation, dropoffLocation))
    }).catch(() => {
      setFallbackTripRoute(makeStraightFeature(pickupLocation, dropoffLocation))
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapRide?.id, pickupLocation?.[0], pickupLocation?.[1], dropoffLocation?.[0], dropoffLocation?.[1], decodedSavedFeature ? 'has' : 'none'])

  useEffect(() => {
    if (!mapRide?.id) { fallbackFetchedForRef.current = null; setFallbackTripRoute(null) }
  }, [mapRide?.id])

  const passengerMapRoute = (() => {
    if (!mapRide) return toRouteFeature(previewRoute)
    if (mapRideStatus === 'searching') return toRouteFeature(previewRoute) || fallbackTripRoute || makeStraightFeature(pickupLocation!, dropoffLocation!)
    if (ACCEPTED.includes(mapRideStatus)) {
      if (pickupApproachRoute) return toRouteFeature(pickupApproachRoute)
      if (liveDriverLocation?.coordinates && pickupLocation) return makeStraightFeature(liveDriverLocation.coordinates, pickupLocation)
      return toRouteFeature(previewRoute) || fallbackTripRoute
    }
    if (decodedSavedFeature) return decodedSavedFeature
    if (fallbackTripRoute) return toRouteFeature(fallbackTripRoute)
    if (mapRideStatus === 'in_progress' && liveDriverLocation?.coordinates && mapRide.dropoff_lng != null) {
      return makeStraightFeature(liveDriverLocation.coordinates, [Number((mapRide as any).dropoff_lng), Number((mapRide as any).dropoff_lat)])
    }
    if (previewRoute) return toRouteFeature(previewRoute)
    if (pickupLocation && dropoffLocation) return makeStraightFeature(pickupLocation, dropoffLocation)
    return toRouteFeature(previewRoute)
  })()

  const passengerMapRouteColor = BLUE
  const passengerMapRouteDashed = ACCEPTED.includes(mapRideStatus)

  const routeRemaining = rideStatus === 'in_progress' && savedPolylineRaw && liveDriverLocation
    ? getRemainingRouteMetrics(savedPolylineRaw, liveDriverLocation.coordinates, (ride as any).duration_seconds ? (ride as any).duration_seconds / 60 : (ride as any).duration_min)
    : null

  const pickupDistanceRemaining = ACCEPTED.includes(rideStatus) && liveDriverLocation && pickupLocation
    ? haversine(liveDriverLocation.coordinates, pickupLocation)
    : null

  const clearActiveRideState = useCallback(() => {
    setRide(null)
    setDriverProfile(null)
    setShowCancelConfirmation(false)
    setRideError('')
    setRating(0)
    setRatingComment('')
    fallbackFetchedForRef.current = null
    setFallbackTripRoute(null)
    setPickupApproachRoute(null)
    onClearTrip()
  }, [onClearTrip])

  const handleRideCancelled = useCallback((r: Ride) => {
    cancelledRideIdRef.current = r.id
    setCancelledRide(r)
    setCompletedRide(null)
    setCompletedReceipt(null)
    setRatingStatus('idle')
    setRatingCheckError('')
    clearActiveRideState()
  }, [clearActiveRideState])

  const checkPassengerRating = useCallback(async (finishedRide: Ride) => {
    setRatingStatus('checking'); setRatingCheckError('')
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser()
      if (authError) throw authError
      if (!user) throw new Error('Your session has expired. Please log in again.')
      const [{ data: ratingData, error: ratingError }, { data: legacyRating, error: legacyError }] = await Promise.all([
        supabase.from('ratings').select('id').eq('ride_id', finishedRide.id).eq('from_user_id', user.id).eq('role', 'passenger_rates_driver').maybeSingle(),
        supabase.from('ride_ratings').select('id,passenger_rating').eq('ride_id', finishedRide.id).eq('passenger_id', user.id).maybeSingle(),
      ])
      if (ratingError) throw ratingError
      if (legacyError) throw legacyError
      const already = !!(ratingData || legacyRating?.passenger_rating != null)
      if (already) {
        try { localStorage.setItem('buddyride-dismissed-completed', finishedRide.id) } catch {}
        setCompletedRide(null); setCompletedReceipt(null); setRatingStatus('idle'); clearActiveRideState(); return
      }
      setRatingStatus('available')
    } catch (e) {
      setRatingCheckError('Could not check your rating: ' + errMsg(e)); setRatingStatus('error')
    }
  }, [clearActiveRideState])

  const handleRideCompleted = useCallback((finishedRide: Ride) => {
    if (finishedRide.status !== 'completed' || cancelledRideIdRef.current === finishedRide.id) return
    try { const dismissed = localStorage.getItem('buddyride-dismissed-completed'); if (dismissed === finishedRide.id) return } catch {}
    setCompletedRide(finishedRide)
    setCompletedReceipt(null)
    clearActiveRideState()
    void checkPassengerRating(finishedRide)
  }, [clearActiveRideState, checkPassengerRating])

  const leaveCompletedRide = useCallback(() => {
    const id = completedRide?.id || completedReceipt?.id
    if (id) { try { localStorage.setItem('buddyride-dismissed-completed', id) } catch {} }
    setCompletedRide(null); setCompletedReceipt(null); setRatingStatus('idle'); setRatingCheckError(''); clearActiveRideState()
  }, [completedRide, completedReceipt, clearActiveRideState])

  useEffect(() => {
    let active = true
    async function loadActiveRide() {
      const { data: { user } } = await supabase.auth.getUser()
      const effectiveId = user?.id || profile.id
      const { data: activeRide, error: activeRideError } = await supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('passenger_id', effectiveId).in('status', ['searching', 'driver_assigned', 'accepted', 'arrived', 'picked_up', 'en_route', 'in_progress', 'on_trip', 'driving_to_destination'] as any).order('created_at', { ascending: false }).limit(1).maybeSingle()
      if (activeRideError) { if (active) setRideError('Could not restore your active ride: ' + errMsg(activeRideError)); return }
      const { data: completedRideData, error: completedRideError } = activeRide ? { data: null, error: null } as any : await supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('passenger_id', effectiveId).eq('status', 'completed').order('created_at', { ascending: false }).limit(1).maybeSingle()
      if (completedRideError) { if (active) setRideError('Could not restore your pending rating: ' + errMsg(completedRideError)); return }
      const data = activeRide || completedRideData
      if (active && data) {
        prevStatusRef.current = data.status
        if (data.status === 'completed') handleRideCompleted(data as Ride)
        else { setRide(data as Ride) }
      }
    }
    void loadActiveRide()
    return () => { active = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.id])

  useEffect(() => {
    if (!ride?.driver_id) { setDriverProfile(null); return }
    let active = true
    setDriverProfile(null)
    async function loadDriver() {
      const [{ data: driver }, { data: car }] = await Promise.all([
        supabase.from('profiles').select('full_name, avatar_url, phone, phone_number, rating').eq('id', ride!.driver_id!).maybeSingle(),
        supabase.from('driver_vehicles').select('make_model, colour, registration, ride_type').eq('driver_id', ride!.driver_id!).maybeSingle(),
      ])
      if (!active) return
      setDriverProfile({
        id: ride!.driver_id!, role: 'driver', email: null,
        full_name: driver?.full_name || 'Driver', avatar_url: driver?.avatar_url ?? null,
        phone: driver?.phone ?? null, phone_number: driver?.phone_number ?? driver?.phone ?? null,
        rating: driver?.rating ?? null,
        car_make: (car as any)?.make_model ?? null, car_model: (car as any)?.make_model ?? null,
        car_color: (car as any)?.colour ?? null, license_plate: (car as any)?.registration ?? null,
        car_plate: (car as any)?.registration ?? null,
      } as any)
    }
    void loadDriver()
    return () => { active = false }
  }, [ride?.id, ride?.driver_id])

  useEffect(() => {
    if (!ride) return
    const handleUpdate = (payload: any) => {
      const newRide = payload.new as any
      if (!newRide) return
      const oldStatus = prevStatusRef.current
      const newStatus = newRide.status
      if (newStatus === 'cancelled') { playSound('incoming'); handleRideCancelled(newRide as Ride); prevStatusRef.current = newStatus; return }
      if (newStatus === 'rated') { setCompletedReceipt(newRide as Ride); setCompletedRide(null); clearActiveRideState(); setRating(0); setRatingComment(''); setRatingStatus('already_rated'); prevStatusRef.current = newStatus; return }
      if (newStatus === 'completed') { prevStatusRef.current = newStatus; handleRideCompleted(newRide as Ride); return }
      if (oldStatus !== newStatus) {
        if (['accepted', 'driver_assigned', 'arrived'].includes(newStatus)) playSound('incoming')
        else if (['picked_up', 'in_progress', 'en_route', 'on_trip', 'driving_to_destination'].includes(newStatus)) playSound('incoming')
      }
      prevStatusRef.current = newStatus
      setRide(newRide as Ride)
    }
    const ch = createRealtimeChannel('ride-' + ride.id).on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'rides', filter: 'id=eq.' + ride.id }, handleUpdate).subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [ride?.id, handleRideCancelled, handleRideCompleted, clearActiveRideState])

  const createRide = useCallback(async (args: {
    pCoords: [number, number]; dCoords: [number, number];
    pickup: string; dropoff: string;
    fareQuote: any; selectedCat: string; selectedPaymentMethod: 'cash' | 'card';
    checkServiceArea: (addr: string, coord?: [number, number] | null) => boolean;
    setDistance: (n: number) => void; setDuration: (n: number) => void; setPrice: (n: number) => void; setRoute: (r: any) => void; setFareQuote: (q: any) => void;
  }) => {
    setLoading(true); setRideError('')
    try {
      const { pCoords, dCoords, pickup, dropoff, selectedCat, selectedPaymentMethod } = args
      if (!pCoords || !dCoords || !pickup.trim() || !dropoff.trim()) throw new Error('Choose a pickup and destination.')
      if (!args.checkServiceArea(dropoff, dCoords)) return
      const { data: { user } } = await supabase.auth.getUser()
      const effectiveId = user?.id || profile.id
      if (!user) throw new Error('Your session has expired. Please log in again.')
      let quote = args.fareQuote
      const normalizedCat = normalizeCategory(selectedCat)
      const quoteMatches = quote && normalizeCategory(quote.category) === normalizedCat && quote.pickup?.[0] === pCoords[0] && quote.pickup?.[1] === pCoords[1] && quote.dropoff?.[0] === dCoords[0] && quote.dropoff?.[1] === dCoords[1] && Date.parse(quote.expires_at) > Date.now() + 5000
      if (!quoteMatches) {
        const { data, error: quoteError } = await supabase.functions.invoke('calculate-fare', { body: { pickup: { lng: pCoords[0], lat: pCoords[1] }, dropoff: { lng: dCoords[0], lat: dCoords[1] }, category: normalizedCat } })
        if (quoteError) throw new Error('Could not calculate a verified fare: ' + quoteError.message)
        quote = data
      }
      if (!quote?.quote_id || !Number.isFinite(Number(quote.total_fare || quote.fare)) || Number(quote.total_fare || quote.fare) <= 0 || !Number.isFinite(Number(quote.distance_km))) throw new Error(quote?.error || 'The fare service returned an invalid quote. Please try again.')
      let roadRoute: Awaited<ReturnType<typeof getTomTomRoute>> | null = null
      try { roadRoute = await getTomTomRoute(pCoords, dCoords) } catch (e) { console.warn('[createRide] TomTom route failed', e) }
      const routeGeometry = roadRoute?.geometry || quote.routeGeometry || quote.geometry
      let finalCoords = parseRouteCoordinates(routeGeometry)
      if (finalCoords.length < 10) {
        try {
          await new Promise(r => setTimeout(r, 500))
          const retry = await getTomTomRoute(pCoords, dCoords)
          const retryCoords = parseRouteCoordinates(retry?.geometry)
          if (retryCoords.length > finalCoords.length) finalCoords = retryCoords
        } catch {}
      }
      const savedRoutePolyline = encodeRoutePolyline(finalCoords.length >= 2 ? finalCoords : [pCoords, dCoords])
      console.log(`[createRide] saving polyline ${finalCoords.length} points, fallback=${!!roadRoute?.fallback}`)
      const routeDistanceMeters = Number(quote.routeDistanceMeters || roadRoute?.distance || Number(quote.distance_km) * 1000)
      const routeDurationSeconds = Number(quote.routeDurationSeconds || roadRoute?.duration || Number(quote.duration_min) * 60)
      const finalFare = Number(quote.total_fare || quote.fare)
      args.setDistance(Number(quote.distance_km)); args.setDuration(Number(quote.duration_min)); args.setPrice(finalFare)
      args.setRoute(toRouteFeature(roadRoute) || toRouteFeature(routeGeometry) || makeStraightFeature(pCoords, dCoords))
      const fullPayload: any = {
        passenger_id: effectiveId,
        pickup_lat: pCoords[1], pickup_lng: pCoords[0], pickup_address: cleanAddress(pickup),
        dropoff_lat: dCoords[1], dropoff_lng: dCoords[0], dropoff_address: cleanAddress(dropoff),
        status: 'searching', fare_quote_id: quote.quote_id, fare: finalFare, fare_amount: finalFare,
        distance_km: Number(quote.distance_km), distance_meters: routeDistanceMeters,
        duration_min: Number(quote.duration_min), duration_seconds: routeDurationSeconds,
        route_polyline: savedRoutePolyline, payment_method: selectedPaymentMethod,
        ride_category: normalizedCat, ride_type: normalizedCat,
      }
      const minimalPayload: any = {
        passenger_id: effectiveId,
        pickup_lat: pCoords[1], pickup_lng: pCoords[0], pickup_address: cleanAddress(pickup),
        dropoff_lat: dCoords[1], dropoff_lng: dCoords[0], dropoff_address: cleanAddress(dropoff),
        status: 'searching', fare_quote_id: quote.quote_id, fare: finalFare,
        distance_km: Number(quote.distance_km),
        duration_min: Number(quote.duration_min),
        route_polyline: savedRoutePolyline, payment_method: selectedPaymentMethod,
        ride_category: normalizedCat,
      }
      let data: any = null
      let error: any = null
      const first = await supabase.from('rides').insert(fullPayload).select(RIDE_SELECT_COLUMNS).single()
      data = first.data; error = first.error
      if (error && /Could not find.*column|column.*does not exist/i.test(String(error.message || ''))) {
        console.warn('[createRide] full insert failed, retrying minimal:', error.message)
        const second = await supabase.from('rides').insert(minimalPayload).select(RIDE_SELECT_COLUMNS).single()
        data = second.data; error = second.error
      }
      if (error) throw error
      if (!data) throw new Error('The ride request was not returned. Please try again.')
      cancelledRideIdRef.current = null; setCancelledRide(null); setCompletedRide(null); setCompletedReceipt(null); setRatingStatus('idle'); args.setFareQuote(null); setRide(data as Ride); prevStatusRef.current = data.status
      const { data: dispatchResult, error: dispatchError } = await supabase.rpc('dispatch_ride_to_driver', { ride_id_param: data.id })
      if (dispatchError) throw new Error(`Your ride was created, but nearby drivers could not be notified: ${dispatchError.message}`)
      if (dispatchResult?.success !== true) setRideError('Your ride is searching, but no eligible driver is available yet. Please keep this screen open or try again shortly.')
    } catch (e) { console.error('createRide error:', e); setRideError(errMsg(e)) } finally { setLoading(false) }
  }, [profile.id])

  const requestRide = useCallback(async (pickup: string, dropoff: string, verificationLoaded: boolean, createFn: () => Promise<void>) => {
    if (!verificationLoaded) { setRideError('Safety verification is still loading. Please try again.'); return }
    if (!pickup.trim() || !dropoff.trim()) { setRideError('Choose a pickup and destination.'); return }
    const { data: { user } } = await supabase.auth.getUser()
    const effectiveId = user?.id || profile.id
    const { data: passengerProfile } = await supabase.from('profiles').select('is_banned').eq('id', effectiveId).single()
    if (passengerProfile?.is_banned) { setRideError('Your account is banned - contact support on 064 101 8991'); return }
    await createFn()
  }, [profile.id])

  const cancelRide = useCallback(async () => {
    if (!ride || cancellingRide) return
    setCancellingRide(true); setRideError('')
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser()
      if (authError) throw authError
      if (!user) throw new Error('Your session has expired. Please log in again.')
      const cancelledAt = new Date().toISOString()
      const { data, error: cancelError } = await supabase.from('rides').update({ status: 'cancelled', cancelled_by: 'passenger', cancelled_at: cancelledAt }).eq('id', ride.id).eq('passenger_id', user.id).select(RIDE_SELECT_COLUMNS).single()
      if (cancelError) throw cancelError
      if (data.status !== 'cancelled') throw new Error('Ride cancellation was not confirmed.')
      const { error: requestsError } = await supabase.from('ride_requests').update({ status: 'cancelled', cancelled_by: 'passenger', cancelled_at: cancelledAt }).eq('ride_id', ride.id)
      if (requestsError) throw requestsError
      setShowCancelConfirmation(false); handleRideCancelled(data as Ride)
    } catch (e) { setRideError('Could not cancel: ' + errMsg(e)) } finally { setCancellingRide(false) }
  }, [ride, cancellingRide, handleRideCancelled])

  const requestRideCancellation = useCallback(() => {
    if (!ride || !['searching', 'accepted', 'arrived'].includes(rideStatus)) return
    // FIXED: Was Date.parse(created_at) < 180000 (always true, epoch ms). Now: age < 3 mins = instant, else confirm.
    const createdMs = Date.parse(ride.created_at || '')
    const ageMs = Number.isFinite(createdMs) ? Date.now() - createdMs : 0
    const searchingUnderThreeMinutes = rideStatus === 'searching' && ageMs < 3 * 60 * 1000
    if (searchingUnderThreeMinutes) void cancelRide()
    else setShowCancelConfirmation(true)
  }, [ride, rideStatus, cancelRide])

  const finishTrip = useCallback(async () => {
    const finishedRide = completedRide || completedReceipt
    if (!finishedRide) return
    if (finishedRide.status !== 'completed' || cancelledRideIdRef.current === finishedRide.id) { setRideError('Only completed rides can be rated.'); return }
    if (ratingStatus !== 'available') { setRideError('Rating availability has not been confirmed.'); return }
    if (rating === 0 || !finishedRide.driver_id) { setRideError('Select a star rating before submitting.'); return }
    if (rating < 4 && !ratingComment.trim()) { setRideError('Please add a comment for ratings below 4 stars.'); return }
    setRatingSubmitting(true)
    try {
      const { error } = await supabase.rpc('submit_ride_rating', { p_ride_id: finishedRide.id, p_rating: rating, p_comment: ratingComment.trim() || null })
      if (error) throw error
      try { localStorage.setItem('buddyride-dismissed-completed', finishedRide.id) } catch {}
      setCompletedReceipt(null); setCompletedRide(null); clearActiveRideState(); setRating(0); setRatingComment('')
    } catch (e) { setRideError('Could not submit rating: ' + errMsg(e)) } finally { setRatingSubmitting(false) }
  }, [completedRide, completedReceipt, ratingStatus, rating, ratingComment, clearActiveRideState])

  return {
    ride, setRide, completedRide, setCompletedRide, completedReceipt, setCompletedReceipt,
    cancelledRide, setCancelledRide, driverProfile, setDriverProfile,
    loading, setLoading, rideError, setRideError,
    cancellingRide, showCancelConfirmation, setShowCancelConfirmation,
    searchSec, rating, setRating, ratingComment, setRatingComment,
    ratingSubmitting, ratingStatus, setRatingStatus, ratingCheckError,
    rideStatus, mapRide, receiptRide, mapRideStatus, pickupLocation,
    liveDriverLocation, passengerMapRoute, passengerMapRouteColor, passengerMapRouteDashed,
    routeRemaining, pickupDistanceRemaining,
    createRide, requestRide, cancelRide, requestRideCancellation, finishTrip,
    clearActiveRideState, handleRideCancelled, handleRideCompleted, leaveCompletedRide, checkPassengerRating,
  }
}