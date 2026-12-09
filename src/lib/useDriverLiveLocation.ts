import { useEffect, useState, useRef } from 'react'
import { supabase } from './supabase'

type DriverLocationRow = {
  driver_id: string
  lat: number
  lng: number
  heading?: number | null
  updated_at: string
}

type DriverLiveLocation = {
  coordinates: [number, number]
  bearing: number
  updatedAt: string
  isStale: boolean
}

export function useDriverLiveLocation(driverId: string | null) {
  const [location, setLocation] = useState<DriverLiveLocation | null>(null)
  const [error, setError] = useState('')
  const lastUpdatedRef = useRef(0)

  useEffect(() => {
    if (!driverId) { setLocation(null); setError(''); lastUpdatedRef.current = 0; return }
    let active = true
    let receivedRealtimeUpdate = false
    let channelHealthy = false
    lastUpdatedRef.current = 0 // FIXED: Was never reset on driver change - old driver's newer timestamp blocked new driver's location forever

    const applyLocation = (row: DriverLocationRow | null) => {
      if (!active) return
      if (!row || !Number.isFinite(row.lng) || !Number.isFinite(row.lat)) { setLocation(null); return }
      if (row.lat === 0 && row.lng === 0) return
      if (row.lat < -90 || row.lat > 90 || row.lng < -180 || row.lng > 180) return
      const ts = new Date(row.updated_at).getTime()
      if (Number.isFinite(ts) && ts < lastUpdatedRef.current) return
      if (Number.isFinite(ts)) lastUpdatedRef.current = ts
      setLocation({
        coordinates: [row.lng, row.lat],
        bearing: Number.isFinite(row.heading) ? (row.heading ?? 0) : 0,
        updatedAt: row.updated_at,
        isStale: Number.isFinite(ts) ? Date.now() - ts > 30000 : true,
      })
    }

    const channel = supabase.channel(`passenger-driver-location-${driverId}`)
      .on('postgres_changes', {
        // FIXED: Was listening to `driver_status` - driver location lives in `driver_locations`, so map never moved. Also initial fetch was from driver_status.
        event: '*', schema: 'public', table: 'driver_locations',
        filter: `driver_id=eq.${driverId}`,
      }, payload => {
        receivedRealtimeUpdate = true
        channelHealthy = true
        if (payload.eventType === 'DELETE') { applyLocation(null); return }
        applyLocation(payload.new as DriverLocationRow)
      })
      .subscribe((status, subscribeError) => {
        if (!active) return
        if (status === 'SUBSCRIBED') { setError(''); channelHealthy = true }
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          // FIXED: Was poll never resumed after channel died - receivedRealtimeUpdate stayed true, map froze. Now poll resumes.
          channelHealthy = false
          receivedRealtimeUpdate = false
          setError(`Live driver location connection failed: ${subscribeError?.message || status}`)
        }
      })

    const fetchOnce = async () => {
      const { data, error: queryError } = await supabase.from('driver_locations')
        // FIXED: Was missing `heading` - bearing was always 0, car icon never rotated
        .select('driver_id,lat,lng,heading,updated_at')
        .eq('driver_id', driverId).maybeSingle()
      if (!active) return
      if (queryError) { setError(`Could not load the driver's location: ${queryError.message}`); return }
      applyLocation(data as DriverLocationRow | null)
    }
    void fetchOnce()

    const poll = setInterval(() => {
      if (!active) return
      // Poll only if realtime hasn't delivered yet OR channel died - was poll stopped forever after first realtime event even if channel later died
      if (receivedRealtimeUpdate && channelHealthy) return
      void fetchOnce()
    }, 3000)

    // FIXED: isStale was computed once at apply time and frozen - driver stopped 5 min ago still showed "live". Now re-evaluates every 5s.
    const staleTick = setInterval(() => {
      if (!active) return
      setLocation(prev => {
        if (!prev) return prev
        const ts = new Date(prev.updatedAt).getTime()
        const stale = Number.isFinite(ts) ? Date.now() - ts > 30000 : true
        return stale === prev.isStale ? prev : { ...prev, isStale: stale }
      })
    }, 5000)

    return () => { active = false; clearInterval(poll); clearInterval(staleTick); void supabase.removeChannel(channel) }
  }, [driverId])

  return { location, error }
}
export default useDriverLiveLocation