// src/hooks/usePlaceSearch.ts
// Pickup / dropoff typing, suggestions, pin-drag, geocode
// SEARCH = Google Places ONLY. Pin-drag + geocode = TomTom (unchanged)
import { useCallback, useEffect, useRef, useState } from 'react'
import { reverseTomTom } from '../lib/tomtom'
import { cleanAddress } from '../lib/passengerHelpers'

const GOOGLE_KEY = import.meta.env.VITE_GOOGLE_PLACES_API_KEY as string
const TOMTOM_KEY = import.meta.env.VITE_TOMTOM_API_KEY as string

// --- GOOGLE: search only ---
async function searchPlaces(query: string, setter: any, setShow: any, bias?: [number, number] | null, seqRef?: { current: number } | null, seqId?: number) {
  if (!query || query.trim().length < 2) { setter([]); setShow(false); return }
  try {
    const res = await fetch(`https://places.googleapis.com/v1/places:autocomplete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': GOOGLE_KEY,
        'X-Goog-FieldMask': 'suggestions.placePrediction.placeId,suggestions.placePrediction.text,suggestions.placePrediction.structuredFormat,suggestions.placePrediction.place'
      },
      body: JSON.stringify({
        input: query.trim(),
        regionCode: 'ZA',
        ...(bias ? { locationBias: { circle: { center: { latitude: bias[1], longitude: bias[0] }, radius: 50000 } } } : {}),
      })
    })
    if (!res.ok) throw new Error(`Search ${res.status}`)
    const json = await res.json()
    if (seqRef && seqId !== undefined && seqId !== seqRef.current) return

    const places = await Promise.all((json.suggestions || []).slice(0, 8).map(async (s: any) => {
      const p = s.placePrediction
      let center: [number, number] = [0, 0]
      try {
        const detail = await fetch(`https://places.googleapis.com/v1/places/${p.placeId}?fields=location`, {
          headers: { 'X-Goog-Api-Key': GOOGLE_KEY, 'X-Goog-FieldMask': 'location' }
        })
        const dj = await detail.json()
        if (dj.location) center = [dj.location.longitude, dj.location.latitude]
      } catch {}
      const main = p.structuredFormat?.mainText?.text || p.text?.text || ''
      const secondary = p.structuredFormat?.secondaryText?.text || ''
      return {
        text: cleanAddress(main),
        place_name: cleanAddress(secondary ? `${main}, ${secondary}` : main),
        center,
      }
    }))
    setter(places)
    setShow(places.length > 0)
  } catch (e) {
    console.log('[Search] failed', e)
    if (seqRef && seqId !== undefined && seqId !== seqRef.current) return
    setter([])
    setShow(false)
  }
}

// --- TOMTOM: geocode fallback - UNCHANGED ---
export async function geocodeAddress(text: string): Promise<[number, number] | null> {
  if (!text?.trim()) return null
  try {
    const params = new URLSearchParams({ key: TOMTOM_KEY, query: text.trim(), limit: '1', countrySet: 'ZA' })
    const res = await fetch(`https://api.tomtom.com/search/2/search/${encodeURIComponent(text.trim())}.json?${params.toString()}`)
    if (!res.ok) return null
    const json = await res.json()
    const r = json.results?.[0]
    if (r?.position) return [r.position.lon, r.position.lat] as [number, number]
  } catch {}
  return null
}

export function usePlaceSearch(location: [number, number] | null) {
  const [pickup, setPickup] = useState('')
  const [dropoff, setDropoff] = useState('')
  const [pickupCoords, setPickupCoords] = useState<[number, number] | null>(null)
  const [dropoffCoords, setDropoffCoords] = useState<[number, number] | null>(null)
  const [pickupSuggestions, setPickupSuggestions] = useState<any[]>([])
  const [dropoffSuggestions, setDropoffSuggestions] = useState<any[]>([])
  const [showPickupSug, setShowPickupSug] = useState(false)
  const [showDropoffSug, setShowDropoffSug] = useState(false)
  const [pinTarget, setPinTarget] = useState<'pickup' | 'dropoff'>('pickup')
  const [isMapMoving, setIsMapMoving] = useState(false)

  const pickupDebounce = useRef<any>(null)
  const dropoffDebounce = useRef<any>(null)
  const pickupAddressRequest = useRef(0)
  const dropoffAddressRequest = useRef(0)
  const mapAddressTimeout = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pickupSearchRef = useRef(0)
  const dropoffSearchRef = useRef(0)

  const pinTargetRef = useRef(pinTarget)
  useEffect(() => { pinTargetRef.current = pinTarget }, [pinTarget])

  const dropoffRef = useRef('')
  dropoffRef.current = dropoff
  const dropoffCoordsRef = useRef<[number, number] | null>(null)
  dropoffCoordsRef.current = dropoffCoords

  useEffect(() => () => {
    if (mapAddressTimeout.current) clearTimeout(mapAddressTimeout.current)
    if (pickupDebounce.current) clearTimeout(pickupDebounce.current)
    if (dropoffDebounce.current) clearTimeout(dropoffDebounce.current)
  }, [])

  const onPickupChange = useCallback((val: string, onReset?: () => void) => {
    onReset?.()
    setPickup(val)
    setPickupCoords(null)
    if (pickupDebounce.current) clearTimeout(pickupDebounce.current)
    const id = ++pickupSearchRef.current
    pickupDebounce.current = setTimeout(() => searchPlaces(val, setPickupSuggestions, setShowPickupSug, location, pickupSearchRef, id), 300)
  }, [location])

  const onDropoffChange = useCallback((val: string, onReset?: () => void) => {
    onReset?.()
    setDropoff(val)
    setDropoffCoords(null)
    if (dropoffDebounce.current) clearTimeout(dropoffDebounce.current)
    const id = ++dropoffSearchRef.current
    dropoffDebounce.current = setTimeout(() => searchPlaces(val, setDropoffSuggestions, setShowDropoffSug, location, dropoffSearchRef, id), 300)
  }, [location])

  const selectPickupSuggestion = useCallback((item: any) => {
    const cleaned = cleanAddress(item.place_name)
    setPickup(cleaned)
    setPickupCoords([item.center[0], item.center[1]])
    setShowPickupSug(false)
    setPinTarget('dropoff')
    return { address: cleaned, coords: [item.center[0], item.center[1]] as [number, number] }
  }, [])

  const selectDropoffSuggestion = useCallback((item: any) => {
    const cleaned = cleanAddress(item.place_name)
    setDropoff(cleaned)
    setDropoffCoords([item.center[0], item.center[1]])
    setShowDropoffSug(false)
    return { address: cleaned, coords: [item.center[0], item.center[1]] as [number, number] }
  }, [])

  const onMapMove = useCallback((coords: [number, number]) => {
    setIsMapMoving(true)
    const target = pinTargetRef.current
    if (target === 'pickup') {
      setPickupCoords(coords)
      setShowPickupSug(false)
      if (mapAddressTimeout.current) clearTimeout(mapAddressTimeout.current)
      const requestId = ++pickupAddressRequest.current
      mapAddressTimeout.current = setTimeout(async () => {
        try {
          const raw = await reverseTomTom(coords)
          const address = cleanAddress(raw)
          if (requestId === pickupAddressRequest.current) { setPickup(address); setIsMapMoving(false) }
        } catch { setIsMapMoving(false) }
      }, 600) as any
    } else {
      setDropoffCoords(coords)
      setShowDropoffSug(false)
      if (mapAddressTimeout.current) clearTimeout(mapAddressTimeout.current)
      const requestId = ++dropoffAddressRequest.current
      mapAddressTimeout.current = setTimeout(async () => {
        try {
          const raw = await reverseTomTom(coords)
          const address = cleanAddress(raw)
          if (requestId === dropoffAddressRequest.current) { setDropoff(address); setIsMapMoving(false) }
        } catch { setIsMapMoving(false) }
      }, 600) as any
    }
  }, [])

  const ensureCoords = useCallback(async () => {
    let pCoords = pickupCoords
    let dCoords = dropoffCoords
    if (!pCoords && pickup.trim()) { pCoords = await geocodeAddress(pickup); if (pCoords) setPickupCoords(pCoords) }
    if (!dCoords && dropoff.trim()) { dCoords = await geocodeAddress(dropoff); if (dCoords) setDropoffCoords(dCoords) }
    if (!pCoords && (!pickup.trim() || /my location|current location/i.test(pickup))) { pCoords = location; setPickupCoords(pCoords) }
    return { pCoords, dCoords }
  }, [pickupCoords, dropoffCoords, pickup, dropoff, location])

  const clear = useCallback(() => {
    setPickup('')
    setDropoff('')
    setPickupCoords(null)
    setDropoffCoords(null)
    setPickupSuggestions([])
    setDropoffSuggestions([])
    setShowPickupSug(false)
    setShowDropoffSug(false)
    setPinTarget('pickup')
  }, [])

  return {
    pickup, setPickup, dropoff, setDropoff,
    pickupCoords, setPickupCoords, dropoffCoords, setDropoffCoords,
    pickupSuggestions, dropoffSuggestions, showPickupSug, showDropoffSug,
    setShowPickupSug, setShowDropoffSug,
    pinTarget, setPinTarget, isMapMoving,
    onPickupChange, onDropoffChange,
    selectPickupSuggestion, selectDropoffSuggestion,
    onMapMove, ensureCoords, clear,
    dropoffRef, dropoffCoordsRef,
  }
}