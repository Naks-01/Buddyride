import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { createRealtimeChannel } from '../lib/realtime'

export function useNearbyCars(pickup?: { lat: number, lng: number } | null, radiusKm = 25) {
  const [nearbyCars, setNearbyCars] = useState<any[]>([])

  // FIXED: Filter by distance - was returning all online drivers worldwide as "nearby"
  const isNearby = (car: any) => {
    if (!pickup || car.lat == null || car.lng == null) return true
    const dLat = (car.lat - pickup.lat) * Math.PI / 180
    const dLng = (car.lng - pickup.lng) * Math.PI / 180
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(pickup.lat * Math.PI / 180) * Math.cos(car.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2
    return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) <= radiusKm
  }

  useEffect(() => {
    const cutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString()
    supabase.from('driver_status').select('*').eq('is_online', true).gt('updated_at', cutoff).then(({ data }) => {
      if (data) setNearbyCars(data.filter(isNearby))
    })
    const ch = createRealtimeChannel('buddyride-cars-live').on('postgres_changes', { event: '*', schema: 'public', table: 'driver_status' }, p => {
      // FIXED: DELETE has p.new = null - was returning early, dead cars stayed forever
      if ((p as any).eventType === 'DELETE') {
        const old = (p as any).old as any
        if (old?.driver_id) setNearbyCars(prev => prev.filter(c => c.driver_id !== old.driver_id))
        return
      }
      const car = p.new as any; if (!car) return
      if (car.is_online && isNearby(car)) setNearbyCars(prev => prev.find(c => c.driver_id === car.driver_id) ? prev.map(c => c.driver_id === car.driver_id ? car : c) : [...prev, car])
      else setNearbyCars(prev => prev.filter(c => c.driver_id !== car.driver_id))
    }).subscribe()
    // FIXED: Prune stale - drivers who lost signal stayed on map forever
    const prune = setInterval(() => {
      const staleCutoff = Date.now() - 5 * 60 * 1000
      setNearbyCars(prev => prev.filter(c => c.updated_at && new Date(c.updated_at).getTime() > staleCutoff))
    }, 30000)
    return () => { clearInterval(prune); supabase.removeChannel(ch) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickup?.lat, pickup?.lng, radiusKm])

  return nearbyCars
}