import { useState, useEffect, useRef } from 'react'
import { reverseTomTom } from '../lib/tomtom'

export function usePassengerLocation() {
  const [location, setLocation] = useState<[number, number] | null>(null)
  const [mapCenter, setMapCenter] = useState<[number, number] | null>(null)
  const [pickup, setPickup] = useState('')
  const [pickupCoords, setPickupCoords] = useState<[number, number] | null>(null)
  const [dropoff, setDropoff] = useState('')
  const [dropoffCoords, setDropoffCoords] = useState<[number, number] | null>(null)
  const [pinTarget, setPinTarget] = useState<'pickup' | 'dropoff'>('pickup')
  const [isMapMoving, setIsMapMoving] = useState(false)
  const mapTimeout = useRef<any>(null)
  const reqId = useRef(0)

  // FIXED: Stale closure - map lib holds first onMapMove, pinTarget never updated
  const pinTargetRef = useRef(pinTarget)
  useEffect(() => { pinTargetRef.current = pinTarget }, [pinTarget])

  // FIXED: Clear debounce timeout on unmount - was leaking + setting state after unmount
  useEffect(() => () => { if (mapTimeout.current) clearTimeout(mapTimeout.current) }, [])

  useEffect(() => {
    if (!('geolocation' in navigator)) return
    navigator.geolocation.getCurrentPosition(async pos => {
      // FIXED: Was accepting (0,0) - bad GPS fix put pickup in ocean
      const { longitude, latitude } = pos.coords
      if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || (longitude === 0 && latitude === 0)) return
      if (longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) return
      const p: [number, number] = [longitude, latitude]
      setLocation(p); setMapCenter(p); setPickupCoords(p)
      try { setPickup(await reverseTomTom(p)) } catch { setPickup('Current location') }
    }, () => { setPickup('') })
  }, [])

  function onMapMove(coords: [number, number], setPickupFn: any, setDropoffFn: any) {
    setIsMapMoving(true)
    const target = pinTargetRef.current
    if (target === 'pickup') setPickupCoords(coords)
    else setDropoffCoords(coords)
    if (mapTimeout.current) clearTimeout(mapTimeout.current)
    const id = ++reqId.current
    mapTimeout.current = setTimeout(async () => {
      try {
        const addr = await reverseTomTom(coords)
        if (id === reqId.current) { target === 'pickup' ? setPickupFn(addr) : setDropoffFn(addr); setIsMapMoving(false) }
      } catch { setIsMapMoving(false) }
    }, 600)
  }

  return { location, mapCenter, setMapCenter, pickup, setPickup, pickupCoords, setPickupCoords, dropoff, setDropoff, dropoffCoords, setDropoffCoords, pinTarget, setPinTarget, isMapMoving, onMapMove }
}