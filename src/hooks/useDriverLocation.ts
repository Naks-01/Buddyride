import { useEffect, useState, useRef, useCallback } from 'react'
import { Geolocation } from '@capacitor/geolocation'
import { supabase } from '../lib/supabase'

function isValidCoordinates(longitude: number, latitude: number) {
  return Number.isFinite(longitude) && Number.isFinite(latitude)
    && longitude !== 0 && latitude !== 0
    && longitude >= -180 && longitude <= 180 && latitude >= -90 && latitude <= 90
}

export function useDriverLocation(driverId: string, isOnline: boolean, hasRide: boolean) {
  const [location, setLocation] = useState<[number, number] | null>(null)
  const [accuracy, setAccuracy] = useState<number | null>(null)
  const [gpsError, setGpsError] = useState('')
  const [permission, setPermission] = useState<'granted' | 'denied' | 'prompt' | 'unknown'>('unknown')
  const lastLoc = useRef<[number, number] | null>(null)
  const lastUploadRef = useRef(0)
  const lastUploadedRef = useRef<[number, number] | null>(null)
  const watchId = useRef<string | null>(null)
  const onlineRef = useRef(isOnline)
  const rideRef = useRef(hasRide)
  const driverRef = useRef(driverId)

  useEffect(() => { onlineRef.current = isOnline }, [isOnline])
  useEffect(() => { rideRef.current = hasRide }, [hasRide])
  useEffect(() => { driverRef.current = driverId }, [driverId])

  const upload = useCallback(async (lng: number, lat: number) => {
    const id = driverRef.current
    if (!id) return
    if (!onlineRef.current && !rideRef.current) return
    const now = Date.now()
    const last = lastUploadedRef.current
    if (last && now - lastUploadRef.current < 3000) return
    if (last && !rideRef.current) {
      const dist = Math.hypot((lng - last[0]) * 111000, (lat - last[1]) * 111000)
      if (dist < 10 && now - lastUploadRef.current < 30000) return
    }
    lastUploadRef.current = now
    lastUploadedRef.current = [lng, lat]
    const updatedAt = new Date().toISOString()
    const [locationResult, statusResult] = await Promise.all([
      supabase.from('driver_locations').upsert({
        driver_id: id, lat, lng,
        is_online: onlineRef.current, updated_at: updatedAt,
      }, { onConflict: 'driver_id' }),
      supabase.from('driver_status').update({
        lat, lng, updated_at: updatedAt,
      }).eq('driver_id', id),
    ])
    if (locationResult.error) console.warn('[useDriverLocation] location upload failed', locationResult.error.message)
    if (statusResult.error) console.warn('[useDriverLocation] live status upload failed', statusResult.error.message)
  }, [])

  const requestLocation = useCallback(() => {
    if (!window.isSecureContext) {
      setGpsError('Location access requires a secure (HTTPS) connection.')
      return
    }
    if (!navigator.geolocation) {
      setGpsError('Location is not available in this browser.')
      return
    }

    navigator.geolocation.getCurrentPosition(position => {
      const { longitude, latitude, accuracy: gpsAccuracy } = position.coords
      if (!isValidCoordinates(longitude, latitude)) {
        setGpsError('GPS returned an invalid location. Waiting for a valid fix.')
        return
      }
      const nextLocation: [number, number] = [longitude, latitude]
      setPermission('granted')
      setAccuracy(gpsAccuracy ?? null)
      setGpsError(gpsAccuracy != null && gpsAccuracy > 100
        ? `GPS accuracy is about ±${Math.round(gpsAccuracy)}m. The map is active; waiting for a more precise fix.`
        : '')
      setLocation(nextLocation)
      lastLoc.current = nextLocation
      void upload(longitude, latitude)
    }, error => {
      if (error.code === error.PERMISSION_DENIED) setPermission('denied')
      setGpsError(error.message || 'Could not get location')
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 })
  }, [upload])

  useEffect(() => {
    let active = true
    let cancelled = false
    const start = async () => {
      if (!window.isSecureContext) {
        setGpsError('Location access requires a secure (HTTPS) connection.')
        return
      }
      try {
        const perm = await Geolocation.requestPermissions()
        if (!active) return
        // FIX: Permission handling - was ignoring denied, watch silently failed
        const status = (perm as any)?.location ?? (perm as any)?.coarseLocation ?? 'unknown'
        setPermission(status === 'granted' ? 'granted' : status === 'denied' ? 'denied' : 'prompt')
        if (status === 'denied') { setGpsError('Location permission denied - enable in Settings to go online'); return }
        const p = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 10000 })
        if (!active || cancelled) return
        const { longitude, latitude } = p.coords
        if (isValidCoordinates(longitude, latitude)) {
          const pos: [number, number] = [longitude, latitude]
          setAccuracy(p.coords.accuracy ?? null)
          setGpsError(p.coords.accuracy != null && p.coords.accuracy > 100
            ? `GPS accuracy is about ±${Math.round(p.coords.accuracy)}m. The map is active; waiting for a more precise fix.`
            : '')
          setLocation(pos); lastLoc.current = pos
          void upload(pos[0], pos[1])
        } else {
          setGpsError('GPS returned an invalid location. Waiting for a valid fix.')
        }
      } catch (e: any) {
        if (active) setGpsError(e?.message || 'Could not get location')
      }
      // FIX: Watch started ONCE - was recreated on every isOnline/hasRide change, leaking watchers
      const id = await Geolocation.watchPosition({ enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 }, (pos, err) => {
        if (err) { setGpsError(err.message || 'GPS error'); return }
        if (!pos?.coords) return
        const { longitude, latitude, accuracy: gpsAccuracy } = pos.coords
        if (!isValidCoordinates(longitude, latitude)) return
        const p: [number, number] = [longitude, latitude]
        setAccuracy(gpsAccuracy ?? null)
        setGpsError(gpsAccuracy != null && gpsAccuracy > 100
          ? `GPS accuracy is about ±${Math.round(gpsAccuracy)}m. The map is active; waiting for a more precise fix.`
          : '')
        setLocation(p); lastLoc.current = p
        void upload(p[0], p[1])
      })
      if (cancelled) { void Geolocation.clearWatch({ id }); return }
      watchId.current = id
    }
    void start()
    return () => {
      cancelled = true
      active = false
      if (watchId.current) { void Geolocation.clearWatch({ id: watchId.current }); watchId.current = null }
    }
    // FIX: Empty deps + refs - watch lives for component life, not recreated on online toggle
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // FIX: When driver goes offline, mark offline in DB - was staying online forever
  useEffect(() => {
    if (isOnline || !driverId || !lastLoc.current) return
    const updatedAt = new Date().toISOString()
    void Promise.all([
      supabase.from('driver_locations').upsert({ driver_id: driverId, lat: lastLoc.current[1], lng: lastLoc.current[0], is_online: false, updated_at: updatedAt }, { onConflict: 'driver_id' }),
      supabase.from('driver_status').update({ is_online: false, updated_at: updatedAt }).eq('driver_id', driverId),
    ]).then(([locationResult, statusResult]) => {
      if (locationResult.error) console.warn('[useDriverLocation] offline location update failed', locationResult.error.message)
      if (statusResult.error) console.warn('[useDriverLocation] offline status update failed', statusResult.error.message)
    })
  }, [isOnline, driverId])

  return { location, lastLoc, gpsError, accuracy, permission, requestLocation }
}
export default useDriverLocation