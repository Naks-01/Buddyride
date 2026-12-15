import { useEffect, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { parseRouteCoordinates } from '../lib/routePolyline'
import { getTomTomRoute } from '../lib/tomtom'

// FIXED: Don't fetch maplibre worker .mjs file - SPA hosts + immutable cache return index.html for it (MIME error).
// Run worker on main thread instead. Must be before any new maplibregl.Map().
;(maplibregl as any).workerClass = null

const TOMTOM_KEY = import.meta.env.VITE_TOMTOM_API_KEY as string
const BLUE = '#0066FF'
const BLUE_DARK = '#0052CC'

// LIMPOPO ONLY — BuddyRide launch area
// Slight padding so border towns (Makhado / Mokopane) don't snap back
const MAX_BOUNDS: [[number, number], [number, number]] = [[26.0, -25.8], [32.8, -21.0]]

function makeMarker(bg: string, size: number, emoji?: string) {
  const el = document.createElement('div')
  el.style.width = `${size}px`
  el.style.height = `${size}px`
  el.style.background = bg
  el.style.border = '3px solid white'
  el.style.borderRadius = '50%'
  el.style.display = 'flex'
  el.style.alignItems = 'center'
  el.style.justifyContent = 'center'
  el.style.fontSize = '20px'
  el.style.boxShadow = '0 4px 12px rgba(0,0,0,.4)'
  if (emoji) el.textContent = emoji
  return el
}

function isValidLocation(location?: [number, number] | null): location is [number, number] {
  return Boolean(location && Number.isFinite(Number(location[0])) && Number.isFinite(Number(location[1]))
    && Number(location[0]) >= -180 && Number(location[0]) <= 180 && Number(location[1]) >= -90 && Number(location[1]) <= 90
    && Number(location[0]) !== 0 && Number(location[1]) !== 0)
}

// FIXED: SA-aware order — SA is [lng +, lat -] = [29, -23]
// If we get [lat, lng] = [-23, 29], swap it back. Fixes line in ocean.
function fixSAOrder(a: number, b: number): [number, number] {
  if (a > 0 && a <= 40 && b < 0 && b >= -40) return [a, b]
  if (a < 0 && a >= -40 && b > 0 && b <= 40) return [b, a]
  return [a, b]
}

function toFixedCoord(c: any): [number, number] | null {
  const x = Number(c?.[0])
  const y = Number(c?.[1])
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  const fixed = fixSAOrder(x, y)
  if (!isValidLocation(fixed)) return null
  return fixed
}

function getStyle(theme: 'dark' | 'light') {
  if (!TOMTOM_KEY || TOMTOM_KEY.length <= 10) throw new Error('TomTom map key is not configured.')
  return {
    version: 8,
    sources: { tomtom: { type: 'raster', tiles: [`https://api.tomtom.com/map/1/tile/basic/${theme === 'dark' ? 'night' : 'main'}/{z}/{x}/{y}.png?key=${TOMTOM_KEY}`], tileSize: 256, maxzoom: 17 } },
    layers: [{ id: 'tomtom', type: 'raster', source: 'tomtom', paint: { 'raster-fade-duration': 0 } }],
  } as any
}

// FIXED: extractCoords now handles ALL formats:
// 1. Supabase route_polyline string like "jztpC_uzrD..."
// 2. Whole ride object { route_polyline, ... } or { ride: { route_polyline } }
// 3. TomTom LineString { geometry: { coordinates: [[lng,lat],...] } }
// 4. Plain array [[lng,lat],...]
// And always fixes SA order, so line never goes to ocean.
function extractCoords(route: any): [number, number][] {
  if (!route) return []
  try {
    const parsed = parseRouteCoordinates(route)
    if (parsed.length >= 2) {
      return parsed.map(c => fixSAOrder(Number(c[0]), Number(c[1]))).filter(c => isValidLocation(c))
    }
    if (route.type === 'Feature' && route.geometry?.coordinates?.length) {
      return route.geometry.coordinates.map((c: any) => toFixedCoord(c)).filter((c: any) => !!c) as [number, number][]
    }
    if (route.geometry?.coordinates?.length) {
      return route.geometry.coordinates.map((c: any) => toFixedCoord(c)).filter((c: any) => !!c) as [number, number][]
    }
    if (Array.isArray(route) && Array.isArray(route[0])) {
      return route.map((c: any) => toFixedCoord(c)).filter((c: any) => !!c) as [number, number][]
    }
    return parsed
  } catch { return [] }
}

function getRouteKey(coords: [number, number][]): string {
  if (!coords.length) return 'none'
  const first = coords[0]
  const last = coords[coords.length - 1]
  const mid = coords[Math.floor(coords.length / 2)]
  const fmt = (c: [number, number]) => `${Number(c[0]).toFixed(4)},${Number(c[1]).toFixed(4)}`
  return `${coords.length}|${fmt(first)}|${fmt(mid)}|${fmt(last)}`
}

export function PassengerTomTomMap({ center, route, driverLocation, pickupLocation, accuracy, availableCars = [], theme = 'light', routeColor = BLUE, routeDashed = false, fitRoute = true, onMapMove }: { center: [number, number] | null; route?: any; driverLocation?: [number, number]; pickupLocation?: [number, number]; accuracy?: number | null; availableCars?: any[]; theme?: 'dark' | 'light'; routeColor?: string; routeDashed?: boolean; fitRoute?: boolean; onMapMove?: (coords: [number, number]) => void }) {
  const [mapFailed, setMapFailed] = useState(false)
  const [mapFallbackReason, setMapFallbackReason] = useState('')
  const mapRef = useRef<maplibregl.Map | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const routeMarkersRef = useRef<maplibregl.Marker[]>([])
  const driverMarkerRef = useRef<maplibregl.Marker | null>(null)
  const pickupMarkerRef = useRef<maplibregl.Marker | null>(null)
  const carMarkersRef = useRef<maplibregl.Marker[]>([])
  const driverAnimationRef = useRef<number | null>(null)
  const driverPositionRef = useRef<[number, number] | null>(null)
  const userHasDraggedRef = useRef(false)
  const onMapMoveRef = useRef(onMapMove)
  const lastDraggedCenterRef = useRef<[number, number] | null>(null)
  const lastRouteKey = useRef('')
  const lastTheme = useRef(theme)
  const lastCenter = useRef<[number, number] | null>(null)
  const lastGPSAt = useRef(0)
  const lastCarsKey = useRef('')
  const routeRef = useRef(route)
  const routeColorRef = useRef(routeColor || BLUE)
  const routeDashedRef = useRef(routeDashed)
  const fitRouteRef = useRef(fitRoute)
  const pendingDrawRef = useRef(false)
  const programmaticMoveRef = useRef(false)
  // FIXED: Live re-fetched route - used when saved polyline is 2-point fallback
  const liveRouteRef = useRef<[number, number][] | null>(null)
  // FIXED: Fetch live route ONCE per route key - stops the spam loop that overwrote 83pts with 2pts
  const fetchedLiveKeyRef = useRef<string | null>(null)

  routeRef.current = route
  routeColorRef.current = routeColor || BLUE
  routeDashedRef.current = routeDashed
  fitRouteRef.current = fitRoute

  useEffect(() => { onMapMoveRef.current = onMapMove }, [onMapMove])

  // FIXED: LIVE RE-FETCH - ONCE ONLY. If saved route is <10 points, fetch real road route live once.
  // Old version re-fetched on every render, spammed TomTom, got throttled to 2pts, overwrote good 83pt route.
  useEffect(() => {
    const coords = extractCoords(route)
    if (coords.length >= 10) { liveRouteRef.current = null; return }
    if (coords.length < 2) return
    const key = getRouteKey(coords)
    if (fetchedLiveKeyRef.current === key) return // already fetched this route, don't spam TomTom
    fetchedLiveKeyRef.current = key
    const from = coords[0]
    const to = coords[coords.length - 1]
    if (!from || !to) return
    let cancelled = false
    console.log(`[PassengerMap] saved route only ${coords.length} points, re-fetching live TomTom route (once)`)
    getTomTomRoute(from, to).then((r: any) => {
      if (cancelled) return
      const fresh = r?.geometry?.coordinates || []
      if (fresh.length >= 10) {
        liveRouteRef.current = fresh as [number, number][]
        console.log(`[PassengerMap] live route ${fresh.length} points, drawing now`)
        lastRouteKey.current = ''
        drawRouteNow(true)
      } else {
        // FIXED: Do NOT retry, do NOT overwrite. Keep saved route, stop looping.
        console.warn(`[PassengerMap] live route fallback (2 pts) - will NOT retry, keeping saved route`)
      }
    }).catch((e) => console.warn('[PassengerMap] live route failed', e))
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route ? getRouteKey(extractCoords(route)) : 'none'])

  function drawRouteNow(forceFit = false) {
    const map = mapRef.current
    if (!map) { pendingDrawRef.current = true; return false }
    const routeId = 'passenger-route'
    const outlineId = 'passenger-route-outline'
    // FIXED: Draw live route if we have it, else saved route
    const curRoute = liveRouteRef.current && liveRouteRef.current.length >= 10
      ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: liveRouteRef.current } }
      : routeRef.current
    const coords = extractCoords(curRoute)
    const coordsKey = curRoute ? getRouteKey(coords) : 'none'
    try {
      if (!curRoute) {
        if (map.getLayer(routeId)) map.removeLayer(routeId)
        if (map.getLayer(outlineId)) map.removeLayer(outlineId)
        if (map.getSource(routeId)) map.removeSource(routeId)
        if (map.getSource(outlineId)) map.removeSource(outlineId)
        routeMarkersRef.current.forEach(marker => marker.remove())
        routeMarkersRef.current = []
        lastRouteKey.current = 'none'
        pendingDrawRef.current = false
        return true
      }
      if (coords.length < 2) { console.log('[PassengerMap] no coords', coordsKey); return true }
      const geo = { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } } as any
      const effectiveColor = routeColorRef.current || BLUE
      if (!map.getSource(routeId) || !map.getSource(outlineId)) {
        try { if (map.getLayer(routeId)) map.removeLayer(routeId) } catch {}
        try { if (map.getLayer(outlineId)) map.removeLayer(outlineId) } catch {}
        try { if (map.getSource(routeId)) map.removeSource(routeId) } catch {}
        try { if (map.getSource(outlineId)) map.removeSource(outlineId) } catch {}
      }
      if (map.getSource(routeId) && map.getSource(outlineId)) {
        ;(map.getSource(routeId) as any).setData(geo)
        ;(map.getSource(outlineId) as any).setData(geo)
        map.setPaintProperty(routeId, 'line-color', effectiveColor)
        if (routeDashedRef.current) map.setPaintProperty(routeId, 'line-dasharray', [2, 1.5])
        else { try { map.setPaintProperty(routeId, 'line-dasharray', undefined as any) } catch {} }
      } else {
        map.addSource(outlineId, { type: 'geojson', data: geo })
        map.addSource(routeId, { type: 'geojson', data: geo })
        map.addLayer({ id: outlineId, type: 'line', source: outlineId, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': 'white', 'line-width': 10 } })
        map.addLayer({ id: routeId, type: 'line', source: routeId, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': effectiveColor, 'line-width': 6, ...(routeDashedRef.current ? { 'line-dasharray': [2, 1.5] } : {}) } })
      }
      console.log('[PassengerMap] drew route', coords.length, 'points')
      const isNew = coordsKey !== lastRouteKey.current
      lastRouteKey.current = coordsKey
      if (routeDashedRef.current) {
        routeMarkersRef.current.forEach(marker => marker.remove())
        routeMarkersRef.current = []
      } else if (routeMarkersRef.current.length === 0) {
        const pEl = makeMarker(BLUE, 28)
        const dEl = makeMarker(BLUE_DARK, 28)
        routeMarkersRef.current = [new maplibregl.Marker({ element: pEl }).setLngLat(coords[0]).addTo(map), new maplibregl.Marker({ element: dEl }).setLngLat(coords[coords.length - 1]).addTo(map)]
      } else {
        routeMarkersRef.current[0].setLngLat(coords[0])
        routeMarkersRef.current[1].setLngLat(coords[coords.length - 1])
      }
      if (fitRouteRef.current && !routeDashedRef.current && (isNew || forceFit)) {
        // FIXED: Don't fitBounds when canvas is 0-size or padding > canvas - causes "cannot fit" warning
        const canvas = map.getCanvas()
        if (canvas.clientWidth > 100 && canvas.clientHeight > 100) {
          try {
            map.resize()
            const bounds = new maplibregl.LngLatBounds()
            coords.forEach(coordinate => bounds.extend(coordinate))
            programmaticMoveRef.current = true
            map.fitBounds(bounds, { padding: { top: 80, bottom: 280, left: 40, right: 40 } })
            setTimeout(() => { programmaticMoveRef.current = false }, 600)
          } catch {}
        }
      }
      pendingDrawRef.current = false
      return true
    } catch (e) {
      console.warn('[PassengerMap] draw failed - will retry on style.load', e)
      pendingDrawRef.current = true
      return false
    }
  }

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    try {
      const routeCenter = extractCoords(route)[0]
      const safeCenter = isValidLocation(center) ? center
        : isValidLocation(lastDraggedCenterRef.current) ? lastDraggedCenterRef.current
        : isValidLocation(driverLocation) ? driverLocation
        : isValidLocation(routeCenter) ? routeCenter
        : [29.4689, -23.9045] as [number, number]
      lastCenter.current = safeCenter
      setMapFailed(false)
      setMapFallbackReason('')
      const map = new maplibregl.Map({
        container: containerRef.current,
        style: getStyle(theme),
        center: [safeCenter[0], safeCenter[1]], zoom: 15,
        attributionControl: false,
        maxBounds: MAX_BOUNDS,
        maxZoom: 17,
        minZoom: 10,
        fadeDuration: 0,
      })
      lastTheme.current = theme
      map.setPadding({ top: 0, bottom: 220, left: 0, right: 0 })
      let errorCount = 0
      let errorTimer: any = null
      map.on('error', (e: any) => {
        if (e?.error?.status === 404) return
        errorCount++
        clearTimeout(errorTimer)
        errorTimer = setTimeout(() => {
          if (errorCount >= 5) {
            setMapFallbackReason('TomTom map tiles failed to load. Check the TomTom key and network connection.')
          }
          errorCount = 0
        }, 3000)
      })
      map.on('load', () => {
        console.log('[PassengerMap] map loaded')
        errorCount = 0
        setMapFallbackReason('')
        drawRouteNow(false)
      })
      map.on('style.load', () => {
        console.log('[PassengerMap] style.load, re-drawing')
        lastRouteKey.current = ''
        drawRouteNow(false)
      })
      map.on('styledata', () => {
        if (pendingDrawRef.current) drawRouteNow(false)
      })
      map.on('movestart', (e: any) => { if (e.originalEvent && !programmaticMoveRef.current) userHasDraggedRef.current = true })
      map.on('moveend', (e: any) => {
        if (programmaticMoveRef.current) return
        if (userHasDraggedRef.current && onMapMoveRef.current && e.originalEvent) {
          const c = map.getCenter()
          lastDraggedCenterRef.current = [c.lng, c.lat]
          onMapMoveRef.current([c.lng, c.lat])
        }
      })
      mapRef.current = map
      return () => {
        clearTimeout(errorTimer)
        routeMarkersRef.current.forEach(m => m.remove()); routeMarkersRef.current = []
        carMarkersRef.current.forEach(m => m.remove()); carMarkersRef.current = []
        driverMarkerRef.current?.remove(); driverMarkerRef.current = null
        pickupMarkerRef.current?.remove(); pickupMarkerRef.current = null
        if (driverAnimationRef.current !== null) cancelAnimationFrame(driverAnimationRef.current)
        try { map.remove() } catch {}
        mapRef.current = null
      }
    } catch (e) {
      console.warn('Passenger map failed', e)
      setMapFallbackReason(e instanceof Error ? e.message : 'The TomTom map could not start on this device.')
      setMapFailed(true)
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !isValidLocation(center)) return
    if (lastCenter.current) {
      const dLat = (Number(center[1]) - Number(lastCenter.current[1])) * 111000
      const dLng = (Number(center[0]) - Number(lastCenter.current[0])) * 98000
      if (Math.hypot(dLat, dLng) < 30) return
    }
    lastCenter.current = center
    programmaticMoveRef.current = true
    map.jumpTo({ center })
    setTimeout(() => { programmaticMoveRef.current = false }, 300)
    userHasDraggedRef.current = false
  }, [center])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (lastTheme.current === theme) return
    lastTheme.current = theme
    try {
      const c = map.getCenter(); const z = map.getZoom()
      map.setStyle(getStyle(theme))
      map.once('style.load', () => {
        map.setPadding({ top: 0, bottom: 220, left: 0, right: 0 })
        map.jumpTo({ center: [c.lng, c.lat], zoom: z })
        if (driverMarkerRef.current) driverMarkerRef.current.addTo(map)
        carMarkersRef.current.forEach(m => m.addTo(map))
        drawRouteNow(false)
      })
    } catch {}
  }, [theme])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !isValidLocation(driverLocation)) {
      driverMarkerRef.current?.remove()
      driverMarkerRef.current = null
      driverPositionRef.current = null
      if (driverAnimationRef.current !== null) cancelAnimationFrame(driverAnimationRef.current)
      return
    }
    const now = Date.now()
    if (now - lastGPSAt.current < 1000 && driverMarkerRef.current) return
    if (driverPositionRef.current) {
      const dLat = (Number(driverLocation[1]) - Number(driverPositionRef.current[1])) * 111000
      const dLng = (Number(driverLocation[0]) - Number(driverPositionRef.current[0])) * 98000
      if (Math.hypot(dLat, dLng) < 5) return
    }
    lastGPSAt.current = now
    try {
      const target: [number, number] = [Number(driverLocation[0]), Number(driverLocation[1])]
      if (!driverMarkerRef.current) {
        const el = makeMarker(BLUE, 44, '🚕')
        driverMarkerRef.current = new maplibregl.Marker({ element: el }).setLngLat(target).addTo(map)
        driverPositionRef.current = target
        return
      }
      if (driverAnimationRef.current !== null) cancelAnimationFrame(driverAnimationRef.current)
      const start = driverPositionRef.current || target
      const startTime = performance.now()
      const animate = (now2: number) => {
        const progress = Math.min((now2 - startTime) / 1000, 1)
        const eased = 1 - Math.pow(1 - progress, 3)
        const position: [number, number] = [
          start[0] + (target[0] - start[0]) * eased,
          start[1] + (target[1] - start[1]) * eased,
        ]
        driverPositionRef.current = position
        driverMarkerRef.current?.setLngLat(position)
        if (progress < 1) driverAnimationRef.current = requestAnimationFrame(animate)
        else driverAnimationRef.current = null
      }
      driverAnimationRef.current = requestAnimationFrame(animate)
    } catch {}
  }, [driverLocation])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (!isValidLocation(pickupLocation)) {
      pickupMarkerRef.current?.remove()
      pickupMarkerRef.current = null
      return
    }
    if (!pickupMarkerRef.current) {
      pickupMarkerRef.current = new maplibregl.Marker({ element: makeMarker(BLUE, 36, '📍') })
        .setLngLat(pickupLocation)
        .addTo(map)
    } else {
      pickupMarkerRef.current.setLngLat(pickupLocation)
    }
  }, [pickupLocation])

  useEffect(() => {
    const map = mapRef.current; if (!map) return
    const key = JSON.stringify((availableCars || []).map((c: any) => `${c.id || ''}:${c.lng || c.current_lng}:${c.lat || c.current_lat}`).sort())
    if (key === lastCarsKey.current) return
    lastCarsKey.current = key
    try {
      carMarkersRef.current.forEach(m => m.remove()); carMarkersRef.current = []
      availableCars.forEach((car: any) => {
        const lng = Number(car.lng || car.current_lng); const lat = Number(car.lat || car.current_lat)
        if (!lng || !lat || Number.isNaN(lng) || Number.isNaN(lat)) return
        const el = makeMarker(BLUE, 36, '🚗')
        carMarkersRef.current.push(new maplibregl.Marker({ element: el }).setLngLat([lng, lat]).addTo(map))
      })
    } catch {}
  }, [availableCars])

  useEffect(() => {
    const map = mapRef.current; if (!map) return
    const coords = extractCoords(route)
    const coordsKey = route ? getRouteKey(coords) : 'none'
    const isNewRoute = coordsKey !== lastRouteKey.current
    if (!isNewRoute && route) {
      try {
        if (map.getLayer('passenger-route')) {
          map.setPaintProperty('passenger-route', 'line-color', routeColor || BLUE)
          if (routeDashed) map.setPaintProperty('passenger-route', 'line-dasharray', [2, 1.5])
        }
      } catch {}
      return
    }
    drawRouteNow(false)
  }, [route, routeColor, routeDashed, fitRoute])

  const isDark = theme === 'dark'

  return (
    <div style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 190, width: '100%', background: isDark ? '#171719' : '#E6F0FF', overflow: 'hidden' }}>
      <div ref={containerRef} style={{ width: '100%', height: '100%', touchAction: 'none' }} />
      {(mapFallbackReason || accuracy != null) && <div role="status" style={{ position: 'absolute', top: 8, left: 12, right: 72, zIndex: 2, padding: '8px 12px', borderRadius: 10, background: mapFallbackReason || (accuracy != null && accuracy > 100) ? '#FFF4CE' : '#E8F5E9', color: mapFallbackReason || (accuracy != null && accuracy > 100) ? '#663C00' : '#14532D', fontSize: 12, fontWeight: 700 }}>
        {mapFallbackReason || (accuracy != null ? `GPS accuracy ±${Math.round(accuracy)}m${accuracy > 100 ? '. Map is active; waiting for a more precise fix.' : ''}` : '')}
      </div>}
      <div style={{ position: 'absolute', top: 80, right: 12, zIndex: 500, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <button onClick={() => mapRef.current?.zoomIn()} style={{ width: 44, height: 44, borderRadius: 12, background: isDark ? '#242426' : '#ffffff', color: isDark ? 'white' : '#111111', border: `1px solid ${isDark ? '#38383a' : '#ddd'}`, fontSize: 22, fontWeight: 900, display: 'grid', placeItems: 'center', boxShadow: '0 4px 16px rgba(0,0,0,.14)', cursor: 'pointer' }}>+</button>
        <button onClick={() => mapRef.current?.zoomOut()} style={{ width: 44, height: 44, borderRadius: 12, background: isDark ? '#242426' : '#ffffff', color: isDark ? 'white' : '#111111', border: `1px solid ${isDark ? '#38383a' : '#ddd'}`, fontSize: 22, fontWeight: 900, display: 'grid', placeItems: 'center', boxShadow: '0 4px 16px rgba(0,0,0,.14)', cursor: 'pointer' }}>−</button>
        <button onClick={() => { const target = isValidLocation(center) ? center : lastDraggedCenterRef.current || driverLocation; if (mapRef.current && isValidLocation(target)) { lastDraggedCenterRef.current = null; userHasDraggedRef.current = false; programmaticMoveRef.current = true; mapRef.current.setCenter(target); mapRef.current.setZoom(15); setTimeout(() => { programmaticMoveRef.current = false }, 300) } }} style={{ width: 44, height: 44, borderRadius: 12, background: BLUE, color: 'white', border: 'none', fontSize: 18, display: 'grid', placeItems: 'center', boxShadow: '0 4px 16px rgba(0,0,0,.14)', cursor: 'pointer' }}>📍</button>
      </div>
    </div>
  )
}
export default PassengerTomTomMap