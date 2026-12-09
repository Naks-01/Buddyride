// src/hooks/useFareEstimate.ts
// Fare quote + route preview + service-area check
import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { getTomTomRoute } from '../lib/tomtom'
import { cleanAddress, errMsg, normalizeCategory, toRouteFeature, makeStraightFeature } from '../lib/passengerHelpers'

type ServiceZone = { id: string; name: string; latitude: number; longitude: number; radius_km: number }
import { haversine } from '../lib/passengerHelpers'

export function useFareEstimate() {
  const [serviceZones, setServiceZones] = useState<ServiceZone[]>([])
  const [serviceZonesLoaded, setServiceZonesLoaded] = useState(false)
  const [serviceZoneError, setServiceZoneError] = useState('')
  const [distance, setDistance] = useState<number | null>(null)
  const [duration, setDuration] = useState(5)
  const [price, setPrice] = useState<number | null>(null)
  const [showEstimate, setShowEstimate] = useState(false)
  const [fareQuote, setFareQuote] = useState<any>(null)
  const [route, setRoute] = useState<any>(undefined)
  const [loading, setLoading] = useState(false)
  const [rideError, setRideError] = useState('')
  const [outOfService, setOutOfService] = useState(false)
  const [outOfServicePlace, setOutOfServicePlace] = useState('')

  // Load service zones once
  useEffect(() => {
    let active = true
    void supabase.from('service_zones').select('id,name,latitude,longitude,radius_km').eq('is_active', true).order('name').then(({ data, error }) => {
      if (!active) return
      if (error) setServiceZoneError(error.message)
      else {
        const loaded = (data || []).map(z => ({
          id: String(z.id),
          name: z.name,
          latitude: z.latitude == null ? Number.NaN : Number(z.latitude),
          longitude: z.longitude == null ? Number.NaN : Number(z.longitude),
          radius_km: z.radius_km == null ? Number.NaN : Number(z.radius_km),
        }))
        setServiceZones(loaded)
      }
      setServiceZonesLoaded(true)
    })
    return () => { active = false }
  }, [])

  const checkServiceArea = useCallback((addr: string, coord?: [number, number] | null) => {
    if (!serviceZonesLoaded) { setRideError('Service-area coverage is still loading. Please try again.'); return false }
    if (serviceZoneError) { setRideError(`Could not load service areas: ${serviceZoneError}`); return false }
    if (!serviceZones.length) { setRideError('No active service areas are configured. Please contact BuddyRide support.'); return false }
    const covered = coord && serviceZones.some(zone => {
      const center: [number, number] = [zone.longitude, zone.latitude]
      return Number.isFinite(zone.latitude) && Number.isFinite(zone.longitude) && Number.isFinite(zone.radius_km) && zone.radius_km > 0 && haversine(coord, center) <= zone.radius_km
    })
    if (covered) return true
    setOutOfServicePlace(cleanAddress(addr))
    setOutOfService(true)
    return false
  }, [serviceZonesLoaded, serviceZoneError, serviceZones])

  const resetEstimate = useCallback(() => {
    setFareQuote(null)
    setDistance(null)
    setPrice(null)
    setShowEstimate(false)
  }, [])

  const calculateEstimate = useCallback(async (pCoords: [number, number] | null, dCoords: [number, number] | null, pickup: string, dropoff: string, selectedCat: string) => {
    if (!dropoff) { setRideError('Enter a destination'); return null }
    setLoading(true)
    try {
      if (!pCoords || !dCoords) { setRideError('Choose valid locations'); return null }
      if (!checkServiceArea(dropoff, dCoords) || !checkServiceArea(pickup, pCoords)) { setLoading(false); return null }
      setRideError('')
      const normalizedCat = normalizeCategory(selectedCat)
      const { data: quote, error } = await supabase.functions.invoke('calculate-fare', {
        body: { pickup: { lng: pCoords[0], lat: pCoords[1] }, dropoff: { lng: dCoords[0], lat: dCoords[1] }, category: normalizedCat },
      })
      if (error) throw new Error(error.message || 'Fare service unavailable')
      // FIXED: Accept total_fare OR fare - edge function returns one or the other
      const totalFare = Number(quote?.total_fare ?? quote?.fare)
      const distKm = Number(quote?.distance_km ?? quote?.distance ?? 0)
      const durMin = Number(quote?.duration_min ?? quote?.duration ?? 5)
      if (!quote?.quote_id || !Number.isFinite(totalFare) || totalFare <= 0) throw new Error(quote?.error || 'Could not obtain a verified fare quote.')
      let roadRoute: Awaited<ReturnType<typeof getTomTomRoute>> | null = null
      try { roadRoute = await getTomTomRoute(pCoords, dCoords) } catch (e) { console.warn('TomTom route unavailable; showing the quote route.', e) }
      const routeGeometry = (quote as any)?.routeGeometry || roadRoute?.geometry || (quote as any)?.geometry || (quote as any)?.route_polyline
      const quoteWithRoute = { ...quote, total_fare: totalFare, fare: totalFare, distance_km: distKm, duration_min: durMin, pickup: pCoords, dropoff: dCoords, category: normalizedCat, routeGeometry, routeDistanceMeters: roadRoute?.distance, routeDurationSeconds: roadRoute?.duration }
      setFareQuote(quoteWithRoute)
      // FIXED: Try roadRoute, then quote geometry / polyline, then straight blue line - never undefined
      setRoute(toRouteFeature(roadRoute) || toRouteFeature(routeGeometry) || makeStraightFeature(pCoords, dCoords))
      setDistance(distKm)
      setDuration(durMin)
      setPrice(totalFare)
      setShowEstimate(true)
      return quoteWithRoute
    } catch (e) {
      setShowEstimate(false)
      setFareQuote(null)
      setRideError('Could not calculate fare: ' + errMsg(e))
      return null
    } finally { setLoading(false) }
  }, [checkServiceArea])

  const clear = useCallback(() => {
    setDistance(null)
    setPrice(null)
    setShowEstimate(false)
    setFareQuote(null)
    setRoute(undefined)
    setRideError('')
  }, [])

  return {
    serviceZones, serviceZonesLoaded, serviceZoneError,
    distance, setDistance, duration, setDuration, price, setPrice,
    showEstimate, setShowEstimate, fareQuote, setFareQuote,
    route, setRoute, loading, setLoading,
    rideError, setRideError,
    outOfService, setOutOfService, outOfServicePlace,
    checkServiceArea, resetEstimate, calculateEstimate, clear,
  }
}