import { useEffect, useRef, useState } from 'react'
import * as tt from '@tomtom-international/web-sdk-maps'
import '@tomtom-international/web-sdk-maps/dist/maps.css'
import { getTomTomRoute as getRoute } from '../lib/tomtom'
import { createRealtimeChannel } from '../lib/realtime'
import { supabase, RIDE_SELECT_COLUMNS, type Profile, type Ride } from '../lib/supabase'
import { DriverCancelReasonSheet, type DriverCancellationReason } from '../components/DriverCancelReasonSheet'
import { parseRouteCoordinates } from '../lib/routePolyline'

const PASSENGER_WAIT_SECONDS = 5 * 60
type RouteData = Awaited<ReturnType<typeof getRoute>>
const BLUE = '#0066FF'
const BLUE_LIGHT = '#E6F0FF'
const ARRIVED_STATUSES = ['arrived', 'driver_arrived']
const isArrivedStatus = (s: string) => ARRIVED_STATUSES.includes(s.toLowerCase())
function toTel(phone: string) { let d = phone.replace(/\D/g, ''); if (d.startsWith('0')) d = '27' + d.slice(1); return d ? `+${d}` : phone }
function distanceMeters(from: [number, number], to: [number, number]) {
  const radians = (degrees: number) => degrees * Math.PI / 180
  const dLat = radians(to[1] - from[1])
  const dLng = radians(to[0] - from[0])
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(from[1])) * Math.cos(radians(to[1])) * Math.sin(dLng / 2) ** 2
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}
function isWebGLAvailable() {
  try {
    const canvas = document.createElement('canvas')
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl') || canvas.getContext('experimental-webgl'))
  } catch { return false }
}
function getTurnArrow(step: any): string {
  const t = `${step?.maneuver?.maneuver || ''} ${step?.maneuver?.instruction || ''} ${step?.instruction || ''}`.toLowerCase()
  if (t.includes('u-turn') || t.includes('uturn') || t.includes('make a u')) return '↩'
  if (t.includes('sharp left') || t.includes('turn sharp left')) return '↰'
  if (t.includes('sharp right') || t.includes('turn sharp right')) return '↱'
  if (t.includes('slight left') || t.includes('keep left') || t.includes('bear left')) return '↖'
  if (t.includes('slight right') || t.includes('keep right') || t.includes('bear right')) return '↗'
  if (t.includes('left')) return '←'
  if (t.includes('right')) return '→'
  if (t.includes('roundabout') || t.includes('circle')) return '↻'
  if (t.includes('arrive') || t.includes('destination') || t.includes('finish')) return '🏁'
  return '↑'
}
function snapToRoute(pos: [number, number], coords: [number, number][]): { snapped: [number, number], heading: number } {
  if (!coords || coords.length < 2) return { snapped: pos, heading: 0 }
  let best: [number, number] = coords[0]
  let bestDist = Infinity
  let bestIdx = 0
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i]; const b = coords[i + 1]
    const dx = b[0] - a[0]; const dy = b[1] - a[1]
    const len2 = dx * dx + dy * dy || 1
    let t = ((pos[0] - a[0]) * dx + (pos[1] - a[1]) * dy) / len2
    t = Math.max(0, Math.min(1, t))
    const p: [number, number] = [a[0] + dx * t, a[1] + dy * t]
    const d = Math.hypot(p[0] - pos[0], p[1] - pos[1])
    if (d < bestDist) { bestDist = d; best = p; bestIdx = i }
  }
  const a = coords[bestIdx]; const b = coords[Math.min(bestIdx + 1, coords.length - 1)]
  const heading = (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180 / Math.PI + 360) % 360
  return { snapped: best, heading }
}
function formatTurnDistance(m: number): string {
  if (!Number.isFinite(m) || m <= 0) return ''
  if (m < 100) return `In ${Math.round(m / 10) * 10}m`
  if (m < 1000) return `In ${Math.round(m / 50) * 50}m`
  return `In ${(m / 1000).toFixed(1)}km`
}
function makeStraightRoute(from: [number, number], to: [number, number]): any {
  const distM = distanceMeters(from, to)
  return { geometry: { type: 'LineString', coordinates: [from, to] }, distance: distM, distanceKm: distM / 1000, duration: distM / 8, durationMin: distM / 8 / 60, legs: [], steps: [], route: null, isFallback: true } as any
}

export function DriverNavigationView({ rideId, profile, onBack }: { rideId: string; profile: Profile; onBack: () => void }) {
  const mapContainerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<any>(null)
  const markerRef = useRef<any>(null)
  const destMarkerRef = useRef<any>(null)
  const latestLocationRef = useRef<[number, number] | null>(null)
  const lastLocationSyncRef = useRef(0)
  const lastProfileSyncRef = useRef(0)
  const arrivedAtRef = useRef<number | null>(null)
  const userHasInteractedRef = useRef(false)
  const routeDataRef = useRef<RouteData | null>(null)
  const lastSpokenRef = useRef('')
  const lastVoiceAtRef = useRef(0)
  const lastVoiceBucketRef = useRef(-1)
  const mapLoadedRef = useRef(false)
  const pendingRouteRef = useRef<any>(null)

  const [effectiveId, setEffectiveId] = useState(profile.id)
  useEffect(() => { supabase.auth.getUser().then(({ data }) => { if (data.user?.id) setEffectiveId(data.user.id) }) }, [profile.id])
  const [ride, setRide] = useState<Ride | null>(null)
  const [rideLoading, setRideLoading] = useState(true)
  const [rideError, setRideError] = useState('')
  const [location, setLocation] = useState<[number, number] | null>(null)
  const [bearing, setBearing] = useState(0)
  const [locationError, setLocationError] = useState('')
  const [routeData, setRouteData] = useState<RouteData | null>(null)
  const [routeUpdatedAt, setRouteUpdatedAt] = useState(0)
  const [routeError, setRouteError] = useState('')
  const [mapReady, setMapReady] = useState(false)
  const [mapError, setMapError] = useState('')
  const [followDriver, setFollowDriver] = useState(true)
  const [threeDimensional, setThreeDimensional] = useState(true)
  const [activeStepIndex, setActiveStepIndex] = useState(0)
  const [now, setNow] = useState(Date.now())
  const [actionBusy, setActionBusy] = useState(false)
  const [showCancelReasonSheet, setShowCancelReasonSheet] = useState(false)
  const [passenger, setPassenger] = useState<{ full_name?: string, phone?: string } | null>(null)
  const [arrivedAt, setArrivedAt] = useState<number | null>(null)
  const [voiceOn, setVoiceOn] = useState(true)

  const rideStatus = String(ride?.status || '').toLowerCase()
  const isOnPickupLeg = ['accepted', 'driver_arriving', 'arrived', 'driver_arrived', 'driver_assigned'].includes(rideStatus)
  const targetLng = ride ? (isOnPickupLeg ? ride.pickup_lng : ride.dropoff_lng) : null
  const targetLat = ride ? (isOnPickupLeg ? ride.pickup_lat : ride.dropoff_lat) : null
  const target: [number, number] | null = (targetLng != null && targetLat != null) ? [targetLng, targetLat] : null

  useEffect(() => { const interval = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(interval) }, [])
  useEffect(() => { routeDataRef.current = routeData; if (routeData) pendingRouteRef.current = routeData }, [routeData])

  useEffect(() => {
    let active = true; setRideLoading(true)
    supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('id', rideId).eq('driver_id', effectiveId).single().then(({ data, error }) => {
      if (!active) return
      if (error || !data) setRideError(error?.message || 'Ride not assigned to you')
      else {
        setRide(data as Ride)
        if ((data as any).passenger_id) supabase.from('profiles').select('full_name,phone').eq('id', (data as any).passenger_id).single().then(({ data: p }) => { if (active && p) setPassenger(p as any) })
        if (isArrivedStatus(String((data as any).status)) && (data as any).arrived_at) { const t = new Date((data as any).arrived_at).getTime(); arrivedAtRef.current = t; setArrivedAt(t) }
      }
      setRideLoading(false)
    })
    const channel = createRealtimeChannel(`driver-nav-${rideId}`).on('postgres_changes', { event: '*', schema: 'public', table: 'rides', filter: `id=eq.${rideId}` }, p => { if (active && p.new) { setRide(p.new as Ride); if (isArrivedStatus(String((p.new as any).status)) && !arrivedAtRef.current) { const t = Date.now(); arrivedAtRef.current = t; setArrivedAt(t) } } }).subscribe()
    return () => { active = false; void supabase.removeChannel(channel) }
  }, [effectiveId, rideId])

  useEffect(() => {
    if (!navigator.geolocation) { setLocationError('Location not available'); return }
    const watchId = navigator.geolocation.watchPosition(pos => {
      const coords: [number, number] = [pos.coords.longitude, pos.coords.latitude]
      if (!Number.isFinite(coords[0]) || !Number.isFinite(coords[1]) || (coords[0] === 0 && coords[1] === 0)) return
      if (latestLocationRef.current) {
        const [oldLng, oldLat] = latestLocationRef.current
        const dLng = coords[0] - oldLng; const dLat = coords[1] - oldLat
        if (Math.abs(dLng) > 0.000005 || Math.abs(dLat) > 0.000005) setBearing((Math.atan2(dLng, dLat) * 180 / Math.PI + 360) % 360)
      }
      latestLocationRef.current = coords; setLocation(coords); setLocationError('')
      const now = Date.now()
      if (now - lastLocationSyncRef.current < 3000) return
      lastLocationSyncRef.current = now
      const updatedAt = new Date(now).toISOString()
      void Promise.all([
        supabase.from('driver_locations').upsert({ driver_id: effectiveId, lat: coords[1], lng: coords[0], is_online: false, updated_at: updatedAt }, { onConflict: 'driver_id' }),
        supabase.from('driver_status').update({ lat: coords[1], lng: coords[0], updated_at: updatedAt }).eq('driver_id', effectiveId),
      ]).then(([locationsResult, statusResult]) => {
        if (locationsResult.error) console.warn('Driver navigation location update failed:', locationsResult.error.message)
        if (statusResult.error) console.warn('Driver navigation location update failed:', statusResult.error.message)
      })
      if (now - lastProfileSyncRef.current >= 10000) {
        lastProfileSyncRef.current = now
        void supabase.from('profiles').update({ current_lat: coords[1], current_lng: coords[0] } as any).eq('id', effectiveId).then(({ error }) => {
          if (error) console.warn('Driver navigation profile location update failed:', error.message)
        })
      }
    }, err => setLocationError(err.message), { enableHighAccuracy: true, maximumAge: 1000, timeout: 10000 })
    return () => navigator.geolocation.clearWatch(watchId)
  }, [effectiveId])

  const hasLocation = location !== null

  useEffect(() => {
    if (!ride || targetLng == null || targetLat == null) return
    let active = true; let refreshing = false
    const refresh = async (force = false) => {
      if (refreshing && !force) return
      const origin = latestLocationRef.current; if (!origin) return
      refreshing = true
      try {
        // FIX: If we are on dropoff leg, use SAVED route_polyline first - it is the full pickup->dropoff road route.
        // Old code re-fetched driver->dropoff every time, which is wrong leg + wastes TomTom calls.
        // For pickup leg, still fetch driver->pickup live.
        if (!isOnPickupLeg && (ride as any).route_polyline) {
          const saved = parseRouteCoordinates((ride as any).route_polyline)
          if (saved.length >= 2) {
            const savedRoute: any = { geometry: { type: 'LineString', coordinates: saved }, distance: distanceMeters(saved[0], saved[saved.length - 1]), distanceKm: distanceMeters(saved[0], saved[saved.length - 1]) / 1000, duration: 0, durationMin: 0, legs: [], steps: (routeDataRef.current as any)?.steps || [], route: null, isFallback: false }
            if (!active) return
            setRouteData(savedRoute); setRouteUpdatedAt(Date.now()); setRouteError('')
            console.log('[Nav] Saved route_polyline OK', saved.length, 'pts')
            return
          }
        }
        const nextRoute = await getRoute(origin, [targetLng, targetLat])
        if (!active) return
        setRouteData(nextRoute); setRouteUpdatedAt(Date.now()); setRouteError(''); if (force) setActiveStepIndex(0)
        console.log('[Nav] TomTom route OK', (nextRoute as any)?.geometry?.coordinates?.length, 'pts')
      } catch (e: any) {
        console.warn('[Nav] TomTom failed, using straight fallback', e.message)
        if (!active) return
        setRouteData(makeStraightRoute(origin, [targetLng, targetLat]) as any)
        setRouteUpdatedAt(Date.now())
        setRouteError(`TomTom: ${e.message} - showing direct line`)
        if (force) setActiveStepIndex(0)
      } finally { refreshing = false }
    }
    void refresh(true)
    const interval = window.setInterval(() => void refresh(), 15000)
    const offRouteCheck = window.setInterval(() => {
      const current = routeDataRef.current
      if (!current?.geometry?.coordinates || !latestLocationRef.current) return
      if ((current as any).isFallback) return
      const coords = current.geometry.coordinates as [number, number][]
      const [lng, lat] = latestLocationRef.current
      let minDist = Infinity
      for (const [rlng, rlat] of coords.slice(0, 200)) { const d = distanceMeters([lng, lat], [rlng, rlat]); if (d < minDist) minDist = d }
      if (minDist > 50) void refresh(true)
    }, 5000)
    return () => { active = false; window.clearInterval(interval); window.clearInterval(offRouteCheck) }
  }, [ride?.id, ride?.status, targetLng, targetLat, hasLocation])

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current || !location) return
    if (!isWebGLAvailable()) { setMapError('Maps are unavailable on this device. Enable hardware acceleration or update Chrome.'); return }
    const apiKey = import.meta.env.VITE_TOMTOM_API_KEY || ''
    if (!apiKey) { setMapError('Map service is not configured. You can continue navigation using the ride details.'); return }
    try {
      const map = tt.map({ key: apiKey, container: mapContainerRef.current as any, center: location, zoom: 17, pitch: 60, bearing: 0, dragPan: true, scrollZoom: true, doubleClickZoom: true, touchZoomRotate: true })
      map.on('dragstart', () => { userHasInteractedRef.current = true; setFollowDriver(false) })
      mapRef.current = map
      map.on('load', () => {
        console.log('[Nav] map loaded')
        mapLoadedRef.current = true
        setMapReady(true)
        if (pendingRouteRef.current) {
          setTimeout(() => drawRouteNow(pendingRouteRef.current), 100)
        }
      })
      ;(map as any).on('style.load', () => {
        setTimeout(() => { if (pendingRouteRef.current) drawRouteNow(pendingRouteRef.current) }, 300)
      })
    } catch (e: any) { setMapError(e.message || 'Map error') }
    return () => { try { mapRef.current?.remove() } catch {} mapRef.current = null; markerRef.current = null; destMarkerRef.current = null; setMapReady(false); mapLoadedRef.current = false }
  }, [Boolean(location)])

  // FIX: Do NOT gate on mapLoadedRef - just try. If style not ready, addSource throws, we retry.
  // Old code deferred forever if load already fired / never fired.
  function drawRouteNow(data: any) {
    const map = mapRef.current
    if (!map || !data?.geometry?.coordinates) { console.warn('[Nav] draw skipped - no map/data'); return }
    const coords = data.geometry.coordinates
    if (coords.length < 2) { console.warn('[Nav] draw skipped - <2 coords'); return }
    const geo = { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } }
    try {
      const hasSource = typeof map.getSource === 'function' && !!map.getSource('driver-route')
      if (!hasSource) {
        if (typeof map.addSource === 'function') map.addSource('driver-route', { type: 'geojson', data: geo })
      } else {
        (map.getSource('driver-route') as any).setData(geo)
      }
      if (typeof map.getLayer === 'function') {
        if (!map.getLayer('driver-route-shadow')) {
          map.addLayer({ id: 'driver-route-shadow', type: 'line', source: 'driver-route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#000', 'line-width': 12, 'line-opacity': 0.25 } })
        }
        if (!map.getLayer('driver-route-line')) {
          map.addLayer({ id: 'driver-route-line', type: 'line', source: 'driver-route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': BLUE, 'line-width': 7, 'line-opacity': 0.95 } })
        }
      }
      console.log('[Nav] drew route', coords.length, 'pts, fallback=', !!(data as any).isFallback)
      pendingRouteRef.current = null
    } catch (e) {
      console.error('[Nav] draw failed, will retry', e)
      pendingRouteRef.current = data
      setTimeout(() => { if (pendingRouteRef.current) drawRouteNow(pendingRouteRef.current) }, 500)
    }
  }

  useEffect(() => { const map = mapRef.current; if (!mapReady || !map) return; try { map.easeTo({ pitch: threeDimensional ? 60 : 0, duration: 400 }) } catch {} }, [threeDimensional, mapReady])
  useEffect(() => {
    if (!mapReady || !routeData?.geometry?.coordinates) return
    drawRouteNow(routeData)
  }, [mapReady, routeData])

  useEffect(() => {
    const map = mapRef.current; if (!mapReady || !map || !location) return
    const coords = (routeData?.geometry?.coordinates || []) as [number, number][]
    const { snapped, heading } = snapToRoute(location, coords)
    const offRoute = coords.length > 1 ? distanceMeters(location, snapped) > 40 : true
    const displayPos = offRoute ? location : snapped
    const displayBearing = offRoute ? bearing : heading
    if (!markerRef.current) { const el = document.createElement('div'); el.innerHTML = `<div style="width:48px;height:48px;background:white;border-radius:50%;box-shadow:0 6px 20px rgba(0,0,0,0.35);display:grid;place-items:center;transform:rotate(${displayBearing}deg)"><div style="width:32px;height:32px;background:#111;border-radius:9px;display:grid;place-items:center;color:white;font-size:18px">🚗</div></div>`; markerRef.current = new tt.Marker({ element: el }).setLngLat(displayPos).addTo(map) }
    markerRef.current.setLngLat(displayPos)
    try { const inner = markerRef.current.getElement()?.firstChild as HTMLElement | null; if (inner) inner.style.transform = `rotate(${displayBearing}deg)` } catch {}
    if (followDriver && !userHasInteractedRef.current) { try { map.easeTo({ center: displayPos, bearing: displayBearing, pitch: threeDimensional ? 60 : 0, duration: 600, easing: (t: number) => t }) } catch { map.setCenter(displayPos) } }
  }, [bearing, followDriver, location, mapReady, threeDimensional, routeData])

  useEffect(() => {
    const map = mapRef.current; if (!mapReady || !map || !target) return
    const bg = isOnPickupLeg ? BLUE : '#dc2626'; const emoji = isOnPickupLeg ? '📍' : '🏁'
    if (!destMarkerRef.current) { const el = document.createElement('div'); el.innerHTML = `<div style="width:40px;height:40px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:${bg};border:3px solid #fff;display:grid;place-items:center;box-shadow:0 4px 16px rgba(0,0,0,0.35)"><span style="transform:rotate(45deg);font-size:20px">${emoji}</span></div>`; destMarkerRef.current = new tt.Marker({ element: el }).setLngLat(target).addTo(map) }
    else { destMarkerRef.current.setLngLat(target); try { destMarkerRef.current.getElement().innerHTML = `<div style="width:40px;height:40px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:${bg};border:3px solid #fff;display:grid;place-items:center;box-shadow:0 4px 16px rgba(0,0,0,0.35)"><span style="transform:rotate(45deg);font-size:20px">${emoji}</span></div>` } catch {} }
  }, [mapReady, targetLng, targetLat, isOnPickupLeg])

  useEffect(() => {
    if (!location || !routeData?.steps?.length) return
    const steps = routeData.steps as any[]
    let best = activeStepIndex
    for (let i = activeStepIndex; i < steps.length; i++) {
      const loc = steps[i]?.maneuver?.location as [number, number] | undefined
      if (!loc) continue
      const dist = distanceMeters(location, loc)
      if (dist < 40) best = Math.min(i + 1, steps.length - 1)
      else break
    }
    if (best !== activeStepIndex) setActiveStepIndex(best)
  }, [location, routeData])

  const steps = (routeData?.steps || []) as any[]
  const currentStep = steps[Math.min(activeStepIndex, Math.max(steps.length - 1, 0))]
  const instruction = currentStep?.maneuver?.instruction || currentStep?.instruction || 'Continue to destination'
  const turnArrow = getTurnArrow(currentStep)
  const turnLoc = currentStep?.maneuver?.location as [number, number] | undefined
  const distanceToTurn = location && turnLoc ? distanceMeters(location, turnLoc) : null
  const distanceLabel = distanceToTurn != null ? formatTurnDistance(distanceToTurn) : ''

  useEffect(() => {
    if (!voiceOn || !instruction || !mapReady) return
    const bucket = distanceToTurn == null ? -1
      : distanceToTurn > 500 ? 500
      : distanceToTurn > 200 ? 200
      : distanceToTurn > 100 ? 100
      : distanceToTurn > 50 ? 50 : 0
    const spokenKey = `${activeStepIndex}|${bucket}`
    if (lastSpokenRef.current === spokenKey) return
    if (Date.now() - lastVoiceAtRef.current < 15000 && bucket === lastVoiceBucketRef.current) return
    lastSpokenRef.current = spokenKey
    lastVoiceBucketRef.current = bucket
    lastVoiceAtRef.current = Date.now()
    try {
      window.speechSynthesis?.cancel()
      const text = bucket > 0 ? `In ${bucket} meters, ${instruction}` : instruction
      const u = new SpeechSynthesisUtterance(text); u.rate = 1.05; u.volume = 0.9
      window.speechSynthesis?.speak(u)
    } catch {}
  }, [instruction, activeStepIndex, voiceOn, mapReady, distanceToTurn])

  async function updateRideStatus(status: 'arrived' | 'in_progress') {
    if (!ride) return
    setActionBusy(true); setRideError('')
    try {
      const current = String(ride.status).toLowerCase()
      if (status === 'arrived' && !['accepted', 'driver_assigned', 'driver_arriving', 'arrived', 'driver_arrived'].includes(current)) throw new Error(`Cannot mark arrived from ${current}`)
      if (status === 'in_progress' && !isArrivedStatus(current)) throw new Error(`Cannot start trip from ${current}`)
      if (status === 'arrived') {
        if (!location || !target) throw new Error('Waiting for your GPS location before confirming arrival.')
        const distance = distanceMeters(location, target)
        if (distance > 50) throw new Error(`Move within 50 metres of the pickup. You are about ${Math.round(distance)} metres away.`)
      }
      const payload: any = { status }
      if (status === 'arrived') payload.arrived_at = new Date().toISOString()
      const { data, error } = await supabase.from('rides').update(payload).eq('id', ride.id).eq('driver_id', effectiveId).select(RIDE_SELECT_COLUMNS).maybeSingle()
      if (error) throw error
      if (!data) throw new Error('Ride changed - refresh and try again')
      setRide(data as Ride)
      if (status === 'arrived') { const t = Date.now(); arrivedAtRef.current = t; setArrivedAt(t) }
    } catch (e: any) { setRideError(e.message) } finally { setActionBusy(false) }
  }
  async function cancelTrip(reason: DriverCancellationReason) {
    if (!ride || actionBusy) return
    setActionBusy(true)
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser()
      if (authError) throw authError
      if (!user) throw new Error('Your session has expired. Please log in again.')
      const { data, error } = await supabase.from('rides')
        .update({ status: 'cancelled', cancelled_by: 'driver', cancelled_at: new Date().toISOString(), cancelled_reason: reason, cancellation_fee: 0 })
        .eq('id', ride.id).eq('driver_id', user.id)
        .select('id,status,cancelled_by,cancelled_at,cancelled_reason,cancellation_fee').maybeSingle()
      if (error) throw error
      if (!data || data.status !== 'cancelled') throw new Error('Ride could not be cancelled. It may already be finished or you may not have permission.')
      setShowCancelReasonSheet(false)
      onBack()
    } catch (e: any) { setRideError(e.message) } finally { setActionBusy(false) }
  }
  async function sendSos() {
    if (!confirm('Send SOS alert to admin?')) return
    try { const { error } = await supabase.from('sos_reports').insert({ user_id: effectiveId, ride_id: ride?.id, message: 'Driver SOS from navigation.', status: 'open', type: 'driver_sos', latitude: location?.[1] ?? null, longitude: location?.[0] ?? null } as any); if (error) throw error; alert('SOS sent to BuddyRide support. If in immediate danger, call 10111 (police) or 10177 (ambulance).') } catch (e: any) { alert(`SOS failed: ${e.message || String(e)}.`) }
  }

  if (rideLoading) return <main style={{ padding: 24, background: '#0b0b0c', color: 'white', minHeight: '100dvh' }}>Loading navigation…</main>
  if (rideError || !ride) return <main style={{ padding: 24, background: '#0b0b0c', color: 'white', minHeight: '100dvh' }}><button onClick={onBack} style={{ padding: '10px 16px', borderRadius: 12, background: '#222', color: 'white', border: 0 }}>← Back</button><p style={{ color: '#ff5555', marginTop: 20 }}>{rideError || 'Ride not found'}</p></main>

  const durationSec = (() => { if (!routeData) return 0; const r: any = routeData; if (r.durationMin != null) return Math.ceil(r.durationMin * 60); if (r.durationSec != null) return Math.ceil(r.durationSec); if (r.duration != null) { if (r.duration > 1000) return Math.ceil(r.duration / 1000); if (r.duration < 100) return Math.ceil(r.duration * 60); return Math.ceil(r.duration) } return 0 })()
  const etaSeconds = routeData ? Math.max(0, durationSec - Math.floor((Date.now() - routeUpdatedAt) / 1000)) : null
  const waitedSeconds = arrivedAt ? Math.floor((now - arrivedAt) / 1000) : 0
  const isArrived = isArrivedStatus(rideStatus)
  const canNoShow = isArrived && waitedSeconds >= PASSENGER_WAIT_SECONDS
  const waitLeft = isArrived ? Math.max(0, PASSENGER_WAIT_SECONDS - waitedSeconds) : 0

  return (
    <main style={{ position: 'fixed', inset: 0, overflow: 'hidden', background: '#dbe4e8', color: '#111827', fontFamily: 'system-ui, sans-serif' }}>
      {mapError
        ? <div role="status" style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', padding: 24, textAlign: 'center', background: '#eef2f6', color: '#344054' }}>{mapError}</div>
        : <div ref={mapContainerRef} style={{ position: 'absolute', inset: 0 }} />}
      <button onClick={onBack} style={{ position: 'absolute', top: 'calc(env(safe-area-inset-top) + 14px)', left: 14, zIndex: 5, minWidth: 46, minHeight: 46, border: 0, borderRadius: 14, background: '#111827', color: 'white', fontSize: 18, fontWeight: 700 }}>←</button>
      <button onClick={() => void sendSos()} style={{ position: 'absolute', top: 'calc(env(safe-area-inset-top) + 14px)', right: 14, zIndex: 5, minWidth: 46, minHeight: 46, border: 0, borderRadius: 14, background: '#dc2626', color: 'white', fontSize: 18, fontWeight: 800 }}>SOS</button>
      <section style={{ position: 'absolute', top: 'calc(env(safe-area-inset-top) + 12px)', left: 68, right: 68, zIndex: 4, minHeight: 78, borderRadius: 16, background: BLUE, color: 'white', display: 'flex', alignItems: 'center', gap: 14, padding: '12px 16px', boxShadow: '0 8px 24px #0005' }}>
        <div style={{ width: 42, height: 42, flex: 'none', borderRadius: 12, background: 'rgba(255,255,255,0.2)', display: 'grid', placeItems: 'center', color: 'white', fontSize: 26 }}>{turnArrow}</div>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 16, fontWeight: 800, lineHeight: 1.25 }}>{distanceLabel ? `${distanceLabel} — ` : ''}{instruction}</div>
          <div style={{ color: '#DCE9FF', fontSize: 13, marginTop: 5 }}>{etaSeconds !== null ? `${Math.floor(etaSeconds / 60)}:${String(etaSeconds % 60).padStart(2, '0')} to ${isOnPickupLeg ? 'pickup' : 'dropoff'}` : 'Finding route'} • {routeData ? `${routeData.distanceKm.toFixed(1)}km` : ''}</div>
        </div>
      </section>
      <div style={{ position: 'absolute', right: 14, bottom: 'calc(42dvh + 24px)', zIndex: 4, display: 'grid', gap: 10 }}>
        <button onClick={() => { userHasInteractedRef.current = false; setFollowDriver(true); if (location && mapRef.current) { try { mapRef.current.easeTo({ center: location, bearing, pitch: threeDimensional ? 60 : 0, duration: 400 }) } catch { mapRef.current.setCenter(location) } } }} style={{ width: 48, height: 48, border: 0, borderRadius: 16, background: followDriver ? BLUE : 'white', boxShadow: '0 3px 14px #0003', fontWeight: 800, color: followDriver ? 'white' : BLUE }}>◎</button>
        <button onClick={() => { userHasInteractedRef.current = true; setFollowDriver(false); mapRef.current?.zoomIn() }} style={{ width: 48, height: 48, border: 0, borderRadius: 16, background: 'white', boxShadow: '0 3px 14px #0003', fontWeight: 800, color: BLUE, fontSize: 24 }}>+</button>
        <button onClick={() => { userHasInteractedRef.current = true; setFollowDriver(false); mapRef.current?.zoomOut() }} style={{ width: 48, height: 48, border: 0, borderRadius: 16, background: 'white', boxShadow: '0 3px 14px #0003', fontWeight: 800, color: BLUE, fontSize: 24 }}>−</button>
        <button onClick={() => setThreeDimensional(v => !v)} style={{ width: 48, height: 48, border: 0, borderRadius: 16, background: threeDimensional ? BLUE : 'white', boxShadow: '0 3px 14px #0003', fontWeight: 800, color: threeDimensional ? 'white' : BLUE }}>{threeDimensional ? '3D' : '2D'}</button>
        <button onClick={() => setVoiceOn(v => !v)} style={{ width: 48, height: 48, border: 0, borderRadius: 16, background: voiceOn ? BLUE : 'white', boxShadow: '0 3px 14px #0003', fontWeight: 800, color: voiceOn ? 'white' : BLUE, fontSize: 18 }}>{voiceOn ? '🔊' : '🔇'}</button>
      </div>
      <section style={{ position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 3, padding: '18px 20px calc(20px + env(safe-area-inset-bottom))', borderRadius: '24px 24px 0 0', background: '#fff', boxShadow: '0 -8px 32px #0002', maxHeight: '42dvh', overflowY: 'auto' }}>
        <div style={{ width: 42, height: 4, borderRadius: 4, background: '#d1d5db', margin: '-6px auto 15px' }} />
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div><div style={{ color: BLUE, textTransform: 'uppercase', fontSize: 11, fontWeight: 800 }}>{isOnPickupLeg ? 'Heading to pickup' : 'Passenger on board'}</div><div style={{ fontSize: 19, fontWeight: 800, marginTop: 3 }}>{isOnPickupLeg ? ride.pickup_address : ride.dropoff_address}</div></div>
          <div style={{ textAlign: 'right' }}><div style={{ fontSize: 21, fontWeight: 900, color: BLUE }}>{etaSeconds !== null ? `${Math.floor(etaSeconds / 60)} min` : '--'}</div><div style={{ color: '#6b7280', fontSize: 12 }}>{routeData?.distanceKm.toFixed(1) || '0'} km</div></div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: BLUE_LIGHT, padding: '10px 12px', borderRadius: 12, marginTop: 12 }}>
          <div><div style={{ fontWeight: 800 }}>{passenger?.full_name || 'Passenger'}</div><div style={{ fontSize: 12, color: '#6b7280' }}>Fare: R{(ride as any).fare_amount ?? (ride as any).fare ?? '—'} • {isArrived ? `Waiting ${Math.floor(waitedSeconds / 60)}:${String(waitedSeconds % 60).padStart(2, '0')}` : rideStatus}</div></div>
          {passenger?.phone && <a href={`tel:${toTel(passenger.phone)}`} style={{ padding: '10px 14px', borderRadius: 10, background: BLUE, color: 'white', fontWeight: 800, textDecoration: 'none' }}>📞 Call</a>}
        </div>
        {isArrived && !canNoShow && <p style={{ fontSize: 13, color: '#b45309', background: '#fef3c7', padding: '8px 10px', borderRadius: 8, marginTop: 10 }}>Waiting for passenger... No-show available in {Math.floor(waitLeft / 60)}:{String(waitLeft % 60).padStart(2, '0')}</p>}
        {['accepted', 'arrived'].includes(rideStatus) && <button disabled={actionBusy} onClick={() => setShowCancelReasonSheet(true)} style={{ width: '100%', minHeight: 48, marginTop: 10, border: '1px solid #fecaca', borderRadius: 12, background: '#fef2f2', color: '#b91c1c', fontWeight: 800 }}>{actionBusy ? 'Cancelling…' : canNoShow ? 'Cancel - Passenger No-Show' : 'Cancel Trip'}</button>}
        {isOnPickupLeg && !isArrived && <button disabled={actionBusy} onClick={() => void updateRideStatus('arrived')} style={{ width: '100%', minHeight: 50, marginTop: 16, border: 0, borderRadius: 14, background: BLUE, color: 'white', fontSize: 15, fontWeight: 800 }}>{actionBusy ? 'Updating…' : 'I have arrived'}</button>}
        {isArrived && <button disabled={actionBusy} onClick={() => void updateRideStatus('in_progress')} style={{ width: '100%', minHeight: 50, marginTop: 16, border: 0, borderRadius: 14, background: BLUE, color: 'white', fontSize: 15, fontWeight: 800 }}>{actionBusy ? 'Updating…' : 'Start Trip → Passenger In'}</button>}
        {rideStatus === 'in_progress' && <div style={{ marginTop: 16, textAlign: 'center', color: '#6b7280' }}>Drive to destination - Complete in DriverHome</div>}
      </section>
      {(rideError || locationError || routeError || mapError) && <div style={{ position: 'absolute', zIndex: 6, left: 12, right: 12, top: 'calc(env(safe-area-inset-top) + 102px)', padding: '10px 12px', borderRadius: 12, background: '#fee2e2', color: '#991b1b', fontSize: 13 }}>{[rideError, locationError, routeError, mapError].filter(Boolean).join(' · ')}</div>}
      <DriverCancelReasonSheet open={showCancelReasonSheet} busy={actionBusy} onClose={() => setShowCancelReasonSheet(false)} onSelect={reason => void cancelTrip(reason)} />
    </main>
  )
}