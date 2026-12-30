// src/hooks/usePlaceSearch.ts
import { useCallback, useEffect, useRef, useState } from 'react'
import { reverseTomTom } from '../lib/tomtom'
import { cleanAddress } from '../lib/passengerHelpers'

const GOOGLE_KEY = import.meta.env.VITE_GOOGLE_PLACES_API_KEY as string
const TOMTOM_KEY = import.meta.env.VITE_TOMTOM_API_KEY as string
const cache = new Map<string, { at: number; places: any[] }>()
const newToken = () => crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`

async function searchPlaces(query: string, setter: any, setShow: any, bias?: [number, number] | null, seqRef?: any, seqId?: number, tokenRef?: any) {
  const q = query.trim()
  if (q.length < 3) { setter([]); setShow(false); return }
  const cacheKey = `${q.toLowerCase()}|${bias ? bias.map(n => n.toFixed(2)).join(',') : ''}`
  const hit = cache.get(cacheKey)
  if (hit && Date.now() - hit.at < 600000) { setter(hit.places); setShow(hit.places.length > 0); return }
  if (tokenRef && !tokenRef.current) tokenRef.current = newToken()
  try {
    const res = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': GOOGLE_KEY,
        'X-Goog-FieldMask': 'suggestions.placePrediction.placeId,suggestions.placePrediction.text,suggestions.placePrediction.structuredFormat,suggestions.placePrediction.distanceMeters' },
      body: JSON.stringify({
        input: q, includedRegionCodes: ['za'], sessionToken: tokenRef?.current,
        ...(bias ? {
          origin: { latitude: bias[1], longitude: bias[0] },
          locationBias: { circle: { center: { latitude: bias[1], longitude: bias[0] }, radius: 30000 } }
        } : {}),
      })
    })
    if (!res.ok) throw new Error(`Search ${res.status}`)
    const json = await res.json()
    if (seqRef && seqId !== seqRef.current) return
    let places = (json.suggestions || []).map((s: any) => {
      const p = s.placePrediction
      const main = p.structuredFormat?.mainText?.text || p.text?.text || ''
      const secondary = p.structuredFormat?.secondaryText?.text || ''
      return { text: cleanAddress(main), place_name: cleanAddress(secondary ? `${main}, ${secondary}` : main),
        placeId: p.placeId, distanceMeters: p.distanceMeters ?? null, center: null }
    })
    places.sort((a: any, b: any) => (a.distanceMeters ?? 1e12) - (b.distanceMeters ?? 1e12))
    const local = places.filter((p: any) => p.distanceMeters != null && p.distanceMeters <= 60000)
    if (local.length) places = local
    places = places.slice(0, 5)
    cache.set(cacheKey, { at: Date.now(), places })
    setter(places); setShow(places.length > 0)
  } catch (e) {
    console.log('[Search] failed', e)
    if (seqRef && seqId !== seqRef.current) return
    setter([]); setShow(false)
  }
}

async function fetchCenter(item: any, tokenRef: any): Promise<[number, number] | null> {
  if (item.center?.[0]) return item.center
  if (!item.placeId) return null
  const token = tokenRef.current; tokenRef.current = null
  const res = await fetch(`https://places.googleapis.com/v1/places/${item.placeId}?fields=location${token ? `&sessionToken=${token}` : ''}`,
    { headers: { 'X-Goog-Api-Key': GOOGLE_KEY, 'X-Goog-FieldMask': 'location' } })
  const dj = await res.json()
  return dj.location ? [dj.location.longitude, dj.location.latitude] : null
}

export async function geocodeAddress(text: string): Promise<[number, number] | null> {
  if (!text?.trim()) return null
  try {
    const params = new URLSearchParams({ key: TOMTOM_KEY, query: text.trim(), limit: '1', countrySet: 'ZA' })
    const res = await fetch(`https://api.tomtom.com/search/2/search/${encodeURIComponent(text.trim())}.json?${params}`)
    if (!res.ok) return null
    const r = (await res.json()).results?.[0]
    if (r?.position) return [r.position.lon, r.position.lat]
  } catch {}
  return null
}

export function usePlaceSearch(location: [number, number] | null) {
  const [pickup, setPickup] = useState(''); const [dropoff, setDropoff] = useState('')
  const [pickupCoords, setPickupCoords] = useState<[number, number] | null>(null)
  const [dropoffCoords, setDropoffCoords] = useState<[number, number] | null>(null)
  const [pickupSuggestions, setPickupSuggestions] = useState<any[]>([])
  const [dropoffSuggestions, setDropoffSuggestions] = useState<any[]>([])
  const [showPickupSug, setShowPickupSug] = useState(false); const [showDropoffSug, setShowDropoffSug] = useState(false)
  const [pinTarget, setPinTarget] = useState<'pickup' | 'dropoff'>('pickup'); const [isMapMoving, setIsMapMoving] = useState(false)
  const pickupDebounce = useRef<any>(null), dropoffDebounce = useRef<any>(null)
  const pickupAddressRequest = useRef(0), dropoffAddressRequest = useRef(0)
  const mapAddressTimeout = useRef<any>(null), pickupSearchRef = useRef(0), dropoffSearchRef = useRef(0)
  const pickupToken = useRef<string | null>(null), dropoffToken = useRef<string | null>(null)
  const pinTargetRef = useRef(pinTarget); useEffect(() => { pinTargetRef.current = pinTarget }, [pinTarget])
  const dropoffRef = useRef(''); dropoffRef.current = dropoff
  const dropoffCoordsRef = useRef<[number, number] | null>(null); dropoffCoordsRef.current = dropoffCoords
  useEffect(() => () => { [mapAddressTimeout, pickupDebounce, dropoffDebounce].forEach(r => r.current && clearTimeout(r.current)) }, [])

  const onPickupChange = useCallback((val: string, onReset?: () => void) => {
    onReset?.(); setPickup(val); setPickupCoords(null)
    if (pickupDebounce.current) clearTimeout(pickupDebounce.current)
    const id = ++pickupSearchRef.current
    pickupDebounce.current = setTimeout(() => searchPlaces(val, setPickupSuggestions, setShowPickupSug, location, pickupSearchRef, id, pickupToken), 400)
  }, [location])
  const onDropoffChange = useCallback((val: string, onReset?: () => void) => {
    onReset?.(); setDropoff(val); setDropoffCoords(null)
    if (dropoffDebounce.current) clearTimeout(dropoffDebounce.current)
    const id = ++dropoffSearchRef.current
    dropoffDebounce.current = setTimeout(() => searchPlaces(val, setDropoffSuggestions, setShowDropoffSug, location, dropoffSearchRef, id, dropoffToken), 400)
  }, [location])

  const selectPickupSuggestion = useCallback(async (item: any) => {
    const cleaned = cleanAddress(item.place_name); setPickup(cleaned); setShowPickupSug(false); setPinTarget('dropoff')
    const coords = await fetchCenter(item, pickupToken); if (coords) setPickupCoords(coords)
    return { address: cleaned, coords: coords as [number, number] }
  }, [])
  const selectDropoffSuggestion = useCallback(async (item: any) => {
    const cleaned = cleanAddress(item.place_name); setDropoff(cleaned); setShowDropoffSug(false)
    const coords = await fetchCenter(item, dropoffToken); if (coords) setDropoffCoords(coords)
    return { address: cleaned, coords: coords as [number, number] }
  }, [])

  const onMapMove = useCallback((coords: [number, number]) => {
    setIsMapMoving(true); const isPickup = pinTargetRef.current === 'pickup'
    if (isPickup) { setPickupCoords(coords); setShowPickupSug(false) } else { setDropoffCoords(coords); setShowDropoffSug(false) }
    if (mapAddressTimeout.current) clearTimeout(mapAddressTimeout.current)
    const reqRef = isPickup ? pickupAddressRequest : dropoffAddressRequest, requestId = ++reqRef.current
    mapAddressTimeout.current = setTimeout(async () => {
      try { const address = cleanAddress(await reverseTomTom(coords))
        if (requestId === reqRef.current) { isPickup ? setPickup(address) : setDropoff(address); setIsMapMoving(false) }
      } catch { setIsMapMoving(false) }
    }, 600)
  }, [])

  const ensureCoords = useCallback(async () => {
    let pCoords = pickupCoords, dCoords = dropoffCoords
    if (!pCoords && pickup.trim()) { pCoords = await geocodeAddress(pickup); if (pCoords) setPickupCoords(pCoords) }
    if (!dCoords && dropoff.trim()) { dCoords = await geocodeAddress(dropoff); if (dCoords) setDropoffCoords(dCoords) }
    if (!pCoords && (!pickup.trim() || /my location|current location/i.test(pickup))) { pCoords = location; setPickupCoords(pCoords) }
    return { pCoords, dCoords }
  }, [pickupCoords, dropoffCoords, pickup, dropoff, location])

  const clear = useCallback(() => {
    setPickup(''); setDropoff(''); setPickupCoords(null); setDropoffCoords(null)
    setPickupSuggestions([]); setDropoffSuggestions([]); setShowPickupSug(false); setShowDropoffSug(false); setPinTarget('pickup')
  }, [])

  return { pickup, setPickup, dropoff, setDropoff, pickupCoords, setPickupCoords, dropoffCoords, setDropoffCoords,
    pickupSuggestions, dropoffSuggestions, showPickupSug, showDropoffSug, setShowPickupSug, setShowDropoffSug,
    pinTarget, setPinTarget, isMapMoving, onPickupChange, onDropoffChange, selectPickupSuggestion, selectDropoffSuggestion,
    onMapMove, ensureCoords, clear, dropoffRef, dropoffCoordsRef }
}