import { useEffect, useState, useRef, useCallback } from 'react'
import { Geolocation } from '@capacitor/geolocation'
import { supabase } from '../lib/supabase'

const valid = (lng: number, lat: number) =>
  Number.isFinite(lng) && Number.isFinite(lat) && lng !== 0 && lat !== 0 && Math.abs(lng) <= 180 && Math.abs(lat) <= 90
const distM = (a: [number, number], b: [number, number]) =>
  Math.hypot((a[0] - b[0]) * 98000, (a[1] - b[1]) * 111000)
function bearingBetween(a: [number, number], b: [number, number]) {
  const dLng = (b[0] - a[0]) * Math.PI / 180
  const y = Math.sin(dLng) * Math.cos(b[1] * Math.PI / 180)
  const x = Math.cos(a[1] * Math.PI / 180) * Math.sin(b[1] * Math.PI / 180)
    - Math.sin(a[1] * Math.PI / 180) * Math.cos(b[1] * Math.PI / 180) * Math.cos(dLng)
  return ((Math.atan2(y, x) * 180 / Math.PI) + 360) % 360
}
function smooth(prev: number, next: number, t: number) {
  let d = (next - prev) % 360
  if (d > 180) d -= 360
  if (d < -180) d += 360
  return ((prev + d * t) + 360) % 360
}

export function useDriverLocation(driverId: string, isOnline: boolean, hasRide: boolean) {
  const [location, setLocation] = useState<[number, number] | null>(null)
  const [bearing, setBearing] = useState(0)
  const [speedKmh, setSpeedKmh] = useState(0)
  const [accuracy, setAccuracy] = useState<number | null>(null)
  const [gpsError, setGpsError] = useState('')
  const [permission, setPermission] = useState<'granted' | 'denied' | 'prompt' | 'unknown'>('unknown')
  const lastLoc = useRef<[number, number] | null>(null)
  const lastTime = useRef(0)
  const bearingRef = useRef(0)
  const lastUpload = useRef(0)
  const lastUploaded = useRef<[number, number] | null>(null)
  const watchId = useRef<string | null>(null)
  const starting = useRef(false)
  const onlineRef = useRef(isOnline), rideRef = useRef(hasRide), driverRef = useRef(driverId)
  useEffect(() => { onlineRef.current = isOnline }, [isOnline])
  useEffect(() => { rideRef.current = hasRide }, [hasRide])
  useEffect(() => { driverRef.current = driverId }, [driverId])

  const upload = useCallback(async (lng: number, lat: number) => {
    const id = driverRef.current
    if (!id || (!onlineRef.current && !rideRef.current)) return
    const now = Date.now(), last = lastUploaded.current
    if (last && now - lastUpload.current < 3000) return
    if (last && !rideRef.current && distM([lng, lat], last) < 10 && now - lastUpload.current < 30000) return
    lastUpload.current = now; lastUploaded.current = [lng, lat]
    const updated_at = new Date().toISOString()
    const effectiveOnline = onlineRef.current || rideRef.current
    const [a, b] = await Promise.all([
      supabase.from('driver_locations').upsert({ driver_id: id, lat, lng, is_online: effectiveOnline, updated_at }, { onConflict: 'driver_id' }),
      supabase.from('driver_status').update({ lat, lng, is_online: effectiveOnline, updated_at }).eq('driver_id', id),
    ])
    if (a.error) console.warn('[GPS] upload failed', a.error.message)
    if (b.error) console.warn('[GPS] status failed', b.error.message)
  }, [])

  const handle = useCallback((coords: any, ts?: number) => {
    const { longitude, latitude, accuracy: acc, heading, speed } = coords || {}
    if (!valid(longitude, latitude)) return
    const p: [number, number] = [longitude, latitude]
    const now = ts || Date.now()
    setAccuracy(acc ?? null)
    setGpsError(acc > 100 ? `GPS accuracy ±${Math.round(acc)}m. Waiting for precise fix.` : '')
    const prev = lastLoc.current, dt = (now - lastTime.current) / 1000
    let kmh = speed != null && speed >= 0 ? speed * 3.6 : 0
    if (prev && dt > 0) {
      const d = distM(prev, p), implied = d / dt * 3.6
      if (implied > 140 && (acc == null || acc > 30)) return
      if (!kmh) kmh = implied
      if (d >= 5) {
        const calc = bearingBetween(prev, p)
        const use = heading != null && heading >= 0 && kmh > 5 ? heading : calc
        bearingRef.current = smooth(bearingRef.current, use, d > 20 ? 0.6 : 0.35)
        setBearing(bearingRef.current)
      }
      if (d < 2 && kmh < 3) { setSpeedKmh(0); return }
    }
    setSpeedKmh(Math.round(kmh))
    lastLoc.current = p; lastTime.current = now
    setLocation(p); void upload(p[0], p[1])
  }, [upload])

  const startWatch = useCallback(async () => {
    if (watchId.current || starting.current) return
    starting.current = true
    try {
      watchId.current = await Geolocation.watchPosition(
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
        (pos, err) => { if (err) setGpsError(err.message || 'GPS error'); else if (pos) handle(pos.coords, pos.timestamp) }
      )
    } catch (e: any) { setGpsError(e?.message || 'Could not start GPS') }
    finally { starting.current = false }
  }, [handle])

  const requestLocation = useCallback(async () => {
    try {
      const p = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 15000, maximumAge: 0 })
      setPermission('granted'); handle(p.coords, p.timestamp); void startWatch()
    } catch (e: any) { setGpsError(e?.message || 'Could not get location') }
  }, [handle, startWatch])

  useEffect(() => {
    let dead = false
    ;(async () => {
      try {
        const perm: any = await Geolocation.requestPermissions()
        if (dead) return
        const s = perm?.location ?? perm?.coarseLocation ?? 'unknown'
        setPermission(s === 'granted' ? 'granted' : s === 'denied' ? 'denied' : 'prompt')
        if (s === 'denied') { setGpsError('Location permission denied'); return }
        const p = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 10000, maximumAge: 0 })
        if (!dead) handle(p.coords, p.timestamp)
      } catch (e: any) { if (!dead) setGpsError(e?.message || 'Could not get location') }
      if (!dead) void startWatch()
    })()
    return () => { dead = true; if (watchId.current) { void Geolocation.clearWatch({ id: watchId.current }); watchId.current = null } }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (isOnline || hasRide || !driverId || !lastLoc.current) return
    const updated_at = new Date().toISOString()
    void Promise.all([
      supabase.from('driver_locations').upsert({ driver_id: driverId, lat: lastLoc.current[1], lng: lastLoc.current[0], is_online: false, updated_at }, { onConflict: 'driver_id' }),
      supabase.from('driver_status').update({ is_online: false, updated_at }).eq('driver_id', driverId),
    ])
  }, [isOnline, hasRide, driverId])

  return { location, bearing, speedKmh, lastLoc, gpsError, accuracy, permission, requestLocation }
}
export default useDriverLocation