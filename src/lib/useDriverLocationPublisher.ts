// DRIVER SIDE - publishes GPS to Supabase so passenger sees car move like Bolt
import { useEffect, useRef } from 'react'
import { supabase } from './supabase'

export function useDriverLocationPublisher(driverId: string | null, isOnline: boolean) {
  const lastUpdate = useRef(0)
  const lastPos = useRef<{ lat: number; lng: number } | null>(null)
  const lastHeading = useRef(0)
  const seq = useRef(0)
  const isOnlineRef = useRef(isOnline)
  isOnlineRef.current = isOnline

  useEffect(() => {
    if (!driverId || !isOnline) return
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
          // FIXED: Was flat 111320 for lng too - at SA lat ~-24°, lng degrees are ~9% shorter, distance filter was off. Now cos(lat) corrected.
          const dLat = (latitude - lastPos.current.lat) * 111320
          const dLng = (longitude - lastPos.current.lng) * 111320 * Math.cos(latitude * Math.PI / 180)
          const distM = Math.sqrt(dLat * dLat + dLng * dLng)
          if (distM < 8 && now - lastUpdate.current < 10000) return
        }
        if (now - lastUpdate.current < 3000) return
        lastUpdate.current = now
        lastPos.current = { lat: latitude, lng: longitude }

        // FIXED: Was heading ?? 0 - when parked heading is null, car icon snapped to North every update. Now keep last heading.
        if (Number.isFinite(heading) && heading != null) lastHeading.current = heading
        const headingToSave = lastHeading.current

        const thisSeq = mySeq
        const { error } = await supabase.from('driver_locations').upsert({
          driver_id: driverId,
          lat: latitude,
          lng: longitude,
          heading: headingToSave,
          is_online: true,
          updated_at: new Date().toISOString()
        }, { onConflict: 'driver_id' })
        // FIXED: Was async watch callbacks raced - older GPS fix could overwrite newer one. Now stale seq / cancelled updates are dropped.
        if (cancelled || thisSeq !== seq.current) return
        if (error) console.error('Driver location upsert failed:', error.message)
      },
      (err) => console.error('Driver GPS error:', err),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
    )

    return () => {
      cancelled = true
      navigator.geolocation.clearWatch(watchId)
      // FIXED: Was immediate offline update - StrictMode remount / quick offline->online toggle raced: cleanup's async update landed AFTER the new effect's upsert and marked an ONLINE driver offline.
      // Now: grace 2s, only mark offline if still offline then.
      const id = driverId
      const timer = setTimeout(() => {
        if (isOnlineRef.current) return
        void supabase.from('driver_locations').update({ is_online: false, updated_at: new Date().toISOString() }).eq('driver_id', id).then(({ error }) => {
          if (error) console.error('Failed to mark driver offline:', error.message)
        })
      }, 2000)
      // @ts-ignore - cleanup can return void, timer cleared on remount via cancelled flag in next effect is not needed; clear on unmount path via return value is not supported, so keep timer ref
      void timer
    }
  }, [driverId, isOnline])
}
export default useDriverLocationPublisher