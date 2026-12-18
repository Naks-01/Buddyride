// src/hooks/useTripFlow.ts - v3 - Bundles deduct ONLY on COMPLETED
import { useRef } from 'react'
import { supabase, RIDE_SELECT_COLUMNS, type Ride } from '../lib/supabase'
import { updateRide } from '../lib/rideUpdates'

export function normalizeRideStatus(raw: any) {
  return String(raw || '').toLowerCase().trim().replace(/[\s-]+/g, '_')
}

export function getDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLon = (lon2 - lon1) * Math.PI / 180
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2)
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

export const ARRIVAL_RADIUS_M = 200

export type TripFlowOpts = {
  profileId: string
  location: [number, number] | null | undefined
  lastLoc: React.MutableRefObject<[number, number] | null>
  onRide: (r: Ride | null) => void
  onIncomingClear: () => void
  onReloadBundle: () => Promise<any>
  onOpenRating: (r: Ride) => void
  notify: (msg: string) => void
  go: (path: string) => void
  stopSound: () => void
  clearTimer: () => void
}

export function useTripFlow(opts: TripFlowOpts) {
  const { profileId, location, lastLoc, onRide, onIncomingClear, onReloadBundle, onOpenRating, notify, go, stopSound, clearTimer } = opts
  const busyRef = useRef(false)
  const getCoords = () => location || lastLoc.current

  const arrivalDistanceMeters = (ride: Ride | null) => {
    if (!ride) return null
    const coords = getCoords()
    if (!coords) return null
    const pickupLat = Number(ride.pickup_lat)
    const pickupLng = Number(ride.pickup_lng)
    if (!Number.isFinite(pickupLat) || !Number.isFinite(pickupLng)) return null
    return getDistanceKm(coords[1], coords[0], pickupLat, pickupLng) * 1000
  }

  const canArrive = (ride: Ride | null) => {
    const d = arrivalDistanceMeters(ride)
    return d !== null && Number.isFinite(d) && (d as number) <= ARRIVAL_RADIUS_M
  }

  async function advanceRideStatus(rideId: string, nextStatus: 'arrived' | 'in_progress'): Promise<Ride> {
    const res: any = await updateRide(rideId, { status: nextStatus })
    if (res && res.error) throw res.error
    if (res && res.id && res.status) return res as Ride
    if (res && res.data && res.data.id) return res.data as Ride
    const { data, error: qErr } = await supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('id', rideId).single()
    if (qErr) throw qErr
    if (!data) throw new Error('The updated ride could not be loaded.')
    return data as Ride
  }

  async function accept(id: string) {
    if (busyRef.current) return
    busyRef.current = true
    clearTimer(); stopSound()
    try {
      // Accept = CHECK ONLY, no deduct. Deduct happens ONLY on Complete.
      const { error } = await supabase.rpc('accept_ride_with_bundle', { p_ride_id: id })
      if (error) { if (String(error.message || '').includes('NO_CREDITS')) { go('/driver/bundle'); return } throw error }
      const { data, error: rideError } = await supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('id', id).single()
      if (rideError) throw rideError
      if (!data) throw new Error('The accepted ride could not be loaded.')
      onRide(data as Ride); onIncomingClear(); await onReloadBundle()
    } catch (e) { notify(`Could not accept this ride: ${e instanceof Error ? e.message : String(e)}`) }
    finally { busyRef.current = false }
  }

  async function decline(id: string) {
    if (busyRef.current) return
    busyRef.current = true
    clearTimer(); stopSound()
    try {
      const { error } = await supabase.rpc('decline_ride', { ride_id_param: id, driver_id_param: profileId })
      if (error) throw error
      onIncomingClear()
    } catch (e) { notify(`Could not decline this ride: ${e instanceof Error ? e.message : String(e)}`) }
    finally { busyRef.current = false }
  }

  async function handleTripAction(ride: Ride | null) {
    if (!ride) return
    if (busyRef.current) return
    busyRef.current = true
    const status = normalizeRideStatus(ride.status)
    if (status === 'cancelled') { notify('Cannot complete a cancelled ride.'); busyRef.current = false; return }
    try {
      if (status === 'accepted') {
        const coords = getCoords()
        if (!coords) { notify('Waiting for a valid GPS location before confirming arrival.'); return }
        const d = getDistanceKm(coords[1], coords[0], Number(ride.pickup_lat), Number(ride.pickup_lng)) * 1000
        if (!Number.isFinite(d) || d > ARRIVAL_RADIUS_M) { notify(`Move within ${ARRIVAL_RADIUS_M} metres of the pickup. You are about ${Math.round(d)} metres away.`); return }
        onRide(await advanceRideStatus(ride.id, 'arrived')); return
      }
      if (status === 'arrived') { onRide(await advanceRideStatus(ride.id, 'in_progress')); return }
      if (status === 'in_progress') {
        const { error } = await supabase.rpc('complete_ride', { p_ride_id: ride.id })
        if (error) throw error
        const { data, error: qErr } = await supabase.from('rides').select(RIDE_SELECT_COLUMNS).eq('id', ride.id).single()
        if (qErr) throw qErr
        if (!data || normalizeRideStatus(data.status) !== 'completed') throw new Error('The ride was not completed.')
        // FIXED v3: BUNDLES DECREASE ONLY HERE - on COMPLETED, not on ACCEPT
        // 1 credit normally, 2 if >=100km. Idempotent in SQL, safe to retry.
        try {
          const { error: deductError } = await supabase.rpc('deduct_bundle_on_complete', { p_ride_id: ride.id })
          if (deductError) console.warn('Bundle deduct failed (ride still completed, admin can fix):', deductError.message)
        } catch (e) { console.warn('Bundle deduct failed (ride still completed):', e) }
        onOpenRating(data as Ride); onRide(null); await onReloadBundle(); return
      }
      notify(`This ride cannot advance from "${status}".`)
    } catch (e) { notify(`Could not update the ride: ${e instanceof Error ? e.message : String(e)}`) }
    finally { busyRef.current = false }
  }

  return { accept, decline, handleTripAction, arrivalDistanceMeters, canArrive, ARRIVAL_RADIUS_M }
}

export default useTripFlow