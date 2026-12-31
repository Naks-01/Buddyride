// DRIVER SIDE - publishes GPS to Supabase so passenger sees car move like Bolt
import { useEffect, useRef } from 'react'
import { supabase } from './supabase'

export function useDriverLocationPublisher(driverId: string | null, isOnline: boolean, hasRide: boolean = false) {
  const lastUpdate = useRef(0)
  const lastPos = useRef<{ lat: number; lng: number } | null>(null)
  const lastHeading = useRef(0)
  const seq = useRef(0)
  const isOnlineRef = useRef(isOnline)
  isOnlineRef.current = isOnline
  const hasRideRef = useRef(hasRide)
  hasRideRef.current = hasRide

  useEffect(() => {
    if (!driverId || (!isOnline && !hasRide)) return
    if (!navigator.geolocation) { console.error('GPS not supported'); return }

    const mySeq = ++seq.current
    let cancelled = false

    const watchId = navigator.geolocation.watchPosition(
      async (pos) => {
        const { latitude, longitude, heading, accuracy } = pos.coords
        if (accuracy != null && accuracy > 100) return
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return
        if (latitude === 0 && longitude === 0) return
        if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return

        const now = Date.now()
        if (lastPos.current) {
          const dLat = (latitude - lastPos.current.lat) * 111320
          const dLng = (longitude - lastPos.current.lng) * 111320 * Math.cos(latitude * Math.PI / 180)
          const distM = Math.sqrt(dLat * dLat + dLng * dLng)
          if (distM < 8 && now - lastUpdate.current < 10000) return
        }
        if (now - lastUpdate.current < 3000) return
        lastUpdate.current = now
        lastPos.current = { lat: latitude, lng: longitude }

        if (Number.isFinite(heading) && heading != null) lastHeading.current = heading
        const headingToSave = lastHeading.current

        const thisSeq = mySeq
        const { error } = await supabase.from('driver_locations').upsert({
          driver_id: driverId,
          lat: latitude,
          lng: longitude,
          heading: headingToSave,
          is_online: isOnlineRef.current || hasRideRef.current,
          updated_at: new Date().toISOString()
        }, { onConflict: 'driver_id' })
        if (cancelled || thisSeq !== seq.current) return
        if (error) console.error('Driver location upsert failed:', error.message)
      },
      (err) => console.error('Driver GPS error:', err),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
    )

    return () => {
      cancelled = true
      navigator.geolocation.clearWatch(watchId)
      const id = driverId
      const timer = setTimeout(() => {
        if (isOnlineRef.current || hasRideRef.current) return
        void supabase.from('driver_locations').update({ is_online: false, updated_at: new Date().toISOString() }).eq('driver_id', id).then(({ error }) => {
          if (error) console.error('Failed to mark driver offline:', error.message)
        })
      }, 2000)
      void timer
    }
  }, [driverId, isOnline, hasRide])
}
export default useDriverLocationPublisher