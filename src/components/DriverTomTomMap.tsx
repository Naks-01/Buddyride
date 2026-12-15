import { useEffect, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { parseRouteCoordinates } from '../lib/routePolyline'
import { getTomTomRoute } from '../lib/tomtom'

// FIXED: Don't fetch maplibre worker .mjs file - SPA hosts + immutable cache return index.html for it (MIME error).
// Run worker on main thread instead. Must be before any new maplibregl.Map().
;(maplibregl as any).workerClass = null

const BLUE = '#0066FF'
const BLUE_DARK = '#0052CC'

// BILL GUARD: lock panning to Limpopo so one stray drag can't load the world in tiles
const MAX_BOUNDS: [[number, number], [number, number]] = [[26.5, -25.5], [32.5, -21.5]]

type Props = {
  center?: [number, number] | null
  driverLocation?: [number, number]
  accuracy?: number | null
  route?: any
  bearing?: number
  speedKmh?: number
  isNavigating?: boolean
  followDriver?: boolean
  theme?: string
  routeColor?: string
  routeDashed?: boolean
  onMapMove?: () => void
  bottomOffset?: number
}

function lerpAngle(a: number, b: number, t: number) {
  let diff = (b - a) % 360
  if (diff > 180) diff -= 360
  if (diff < -180) diff += 360
  return a + diff * t
}

function isValidLocation(location?: [number, number] | null): location is [number, number] {
  if (!location) return false
  const lng = Number(location[0])
  const lat = Number(location[1])
  return Number.isFinite(lng) && Number.isFinite(lat)
    && lng >= -180 && lng <= 180 && lat >= -90 && lat <= 90
    && lng !== 0 && lat !== 0
}

// FIXED: SA-aware order — SA is [lng +, lat -] = [29, -23]
// If we get [lat, lng] = [-23, 29], swap it back. Fixes line in ocean + snap-to-route jumping.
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

// FIXED: extractCoords now handles ALL formats:
// 1. Supabase route_polyline string like "jztpC_uzrD..."
// 2. Whole ride object { route_polyline, ... } or { ride: { route_polyline } }
// 3. TomTom LineString { geometry: { coordinates: [[lng,lat],...] } }
// 4. Plain array [[lng,lat],...]
// And always fixes SA order.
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

function getRouteKey(route: any): string {
  if (!route) return 'none'
  const coords = extractCoords(route)
  if (!coords.length) return 'empty'
  const first = coords[0]
  const last = coords[coords.length - 1]
  const mid = coords[Math.floor(coords.length / 2)]
  const fmt = (c: [number, number]) => `${Number(c[0]).toFixed(4)},${Number(c[1]).toFixed(4)}`
  return `${coords.length}|${fmt(first)}|${fmt(mid)}|${fmt(last)}`
}

function snapToRoute(pos: [number, number], coords: [number, number][]): { snapped: [number, number], heading: number } {
  if (coords.length < 2) return { snapped: pos, heading: 0 }
  let best: [number, number] = coords[0]
  let bestDist = Infinity
  let bestIdx = 0
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i]
    const b = coords[i + 1]
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const len2 = dx * dx + dy * dy || 1
    let t = ((pos[0] - a[0]) * dx + (pos[1] - a[1]) * dy) / len2
    t = Math.max(0, Math.min(1, t))
    const p: [number, number] = [a[0] + dx * t, a[1] + dy * t]
    const d = Math.hypot(p[0] - pos[0], p[1] - pos[1])
    if (d < bestDist) { bestDist = d; best = p; bestIdx = i }
  }
  const a = coords[bestIdx]
  const b = coords[Math.min(bestIdx + 1, coords.length - 1)]
  const heading = Math.atan2(b[0] - a[0], b[1] - a[1]) * 180 / Math.PI
  return { snapped: best, heading }
}

function getMapStyle(theme: string | undefined) {
  const isDark = theme === 'dark'
  const tomtomKey = import.meta.env.VITE_TOMTOM_API_KEY as string | undefined
  if (tomtomKey) {
    const tomtomStyle = isDark ? 'night' : 'main'
    return {
      version: 8,
      sources: {
        tomtom: {
          type: 'raster',
          tiles: [`https://api.tomtom.com/map/1/tile/basic/${tomtomStyle}/{z}/{x}/{y}.png?key=${tomtomKey}`],
          tileSize: 256,
          attribution: '© TomTom © OpenStreetMap',
          maxzoom: 17,
        },
      },
      layers: [{ id: 'tomtom', type: 'raster', source: 'tomtom', paint: { 'raster-fade-duration': 0 } }],
    } as any
  }
  return {
    version: 8,
    sources: {
      osm: {
        type: 'raster',
        tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        attribution: '© OpenStreetMap',
        maxzoom: 17,
      },
    },
    layers: [{ id: 'osm', type: 'raster', source: 'osm', paint: { 'raster-fade-duration': 0 } }],
  } as any
}

function ensureRouteLayers(map: maplibregl.Map, geo: any, isDark: boolean, routeColor: string, routeDashed: boolean) {
  const routeId = 'route'
  const outlineId = 'route-outline'
  const effectiveColor = routeColor || BLUE
  if (!map.getSource(routeId)) {
    map.addSource(outlineId, { type: 'geojson', data: geo })
    map.addSource(routeId, { type: 'geojson', data: geo })
    map.addLayer({ id: outlineId, type: 'line', source: outlineId, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': isDark ? '#0e0e10' : 'white', 'line-width': 10 } })
    map.addLayer({ id: routeId, type: 'line', source: routeId, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': effectiveColor, 'line-width': 6, ...(routeDashed ? { 'line-dasharray': [2, 1.5] } : {}) } })
  } else {
    ;(map.getSource(routeId) as any).setData(geo)
    ;(map.getSource(outlineId) as any).setData(geo)
    try {
      map.setPaintProperty(routeId, 'line-color', effectiveColor)
      if (routeDashed) map.setPaintProperty(routeId, 'line-dasharray', [2, 1.5])
      else { try { map.setPaintProperty(routeId, 'line-dasharray', undefined as any) } catch {} }
    } catch {}
  }
}

function drawRoute(map: maplibregl.Map, route: any, isDark: boolean, routeColor: string, routeDashed: boolean, shouldFit: boolean): boolean {
  const routeId = 'route'
  const outlineId = 'route-outline'
  const remove = () => {
    try {
      if (map.getLayer(routeId)) map.removeLayer(routeId)
      if (map.getLayer(outlineId)) map.removeLayer(outlineId)
      if (map.getSource(routeId)) map.removeSource(routeId)
      if (map.getSource(outlineId)) map.removeSource(outlineId)
    } catch (e) { console.warn('[DriverMap] remove route failed', e) }
  }
  if (!route) { remove(); return true }
  const coords = extractCoords(route)
  if (coords.length < 2) {
    console.warn('[DriverMap] drawRoute: no coords', { routeKey: getRouteKey(route), route })
    remove(); return true
  }
  const geo = { type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: {} } as any
  try {
    if (!map.getSource(routeId) || !map.getSource(outlineId)) {
      remove()
    }
    ensureRouteLayers(map, geo, isDark, routeColor, routeDashed)
    console.log('[DriverMap] drew route', coords.length, 'points')
    if (shouldFit) {
      // FIXED: Don't fitBounds when canvas is 0-size or padding > canvas - causes "cannot fit" warning
      const canvas = map.getCanvas()
      if (canvas.clientWidth > 100 && canvas.clientHeight > 100) {
        try {
          map.resize()
          const bounds = new maplibregl.LngLatBounds()
          coords.forEach(c => bounds.extend(c))
          map.fitBounds(bounds, { padding: { top: 72, bottom: 240, left: 36, right: 36 }, duration: 0, maxZoom: 16.5 })
        } catch {}
      }
    }
    return true
  } catch (e) {
    console.warn('[DriverMap] addSource/addLayer failed - will retry on style.load', e)
    return false
  }
}

export function DriverTomTomMap({ center, driverLocation, accuracy, route, bearing = 0, followDriver = true, onMapMove, theme = 'light', routeColor = BLUE, routeDashed = false, bottomOffset = 0 }: Props) {
  const [mapFailed, setMapFailed] = useState(false)
  const [mapFallbackReason, setMapFallbackReason] = useState('')
  const mapRef = useRef<maplibregl.Map | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const markerRef = useRef<maplibregl.Marker | null>(null)
  const markerElRef = useRef<HTMLDivElement | null>(null)
  const followRef = useRef(followDriver)
  const onMapMoveRef = useRef(onMapMove)
  const animRef = useRef<number | null>(null)
  const currentPos = useRef<[number, number] | null>(null)
  const currentBearing = useRef(0)
  const routeRef = useRef(route)
  const routeCoordsRef = useRef<[number, number][]>([])
  const lastRouteKey = useRef('')
  const lastTheme = useRef(theme)
  const lastGPSAt = useRef(0)
  const isDark = theme === 'dark'
  const bottomOffsetRef = useRef(bottomOffset)
  const pendingDrawRef = useRef(false)
  const hasFittedRef = useRef(false)
  // FIXED: Live re-fetched route - used when saved polyline is 2-point fallback
  const liveRouteRef = useRef<[number, number][] | null>(null)
  // FIXED: Fetch live route ONCE per route key - stops spam loop that overwrote 83pts with 2pts
  const fetchedLiveKeyRef = useRef<string | null>(null)

  routeRef.current = route
  // FIXED: Use live route for snapping if we have it, else saved route
  routeCoordsRef.current = liveRouteRef.current && liveRouteRef.current.length >= 10 ? liveRouteRef.current : extractCoords(route)

  useEffect(() => { followRef.current = followDriver }, [followDriver])
  useEffect(() => { onMapMoveRef.current = onMapMove }, [onMapMove])
  useEffect(() => { bottomOffsetRef.current = bottomOffset }, [bottomOffset])

  function getPadding() {
    return { top: 56, bottom: bottomOffsetRef.current, left: 0, right: 0 }
  }

  function tryDraw(shouldFit: boolean) {
    const map = mapRef.current
    if (!map) { pendingDrawRef.current = true; return }
    // FIXED: Draw live route if we have it, else saved route
    const routeToDraw = liveRouteRef.current && liveRouteRef.current.length >= 10
      ? { type: 'Feature', geometry: { type: 'LineString', coordinates: liveRouteRef.current }, properties: {} }
      : routeRef.current
    const ok = drawRoute(map, routeToDraw, theme === 'dark', routeColor || BLUE, routeDashed, shouldFit)
    if (!ok) pendingDrawRef.current = true
    else pendingDrawRef.current = false
  }

  // FIXED: LIVE RE-FETCH - ONCE ONLY. If saved route is <10 points, fetch real road route live once.
  // Old version re-fetched on every render, spammed TomTom, got throttled to 2pts, overwrote good 83pt route.
  useEffect(() => {
    const coords = extractCoords(route)
    if (coords.length >= 10) { liveRouteRef.current = null; return }
    if (coords.length < 2) return
    const key = getRouteKey(route)
    if (fetchedLiveKeyRef.current === key) return // already fetched this route, don't spam TomTom
    fetchedLiveKeyRef.current = key
    const from = coords[0]
    const to = coords[coords.length - 1]
    if (!from || !to) return
    let cancelled = false
    console.log(`[DriverMap] saved route only ${coords.length} points, re-fetching live TomTom route (once)`)
    getTomTomRoute(from, to).then((r: any) => {
      if (cancelled) return
      const fresh = r?.geometry?.coordinates || []
      if (fresh.length >= 10) {
        liveRouteRef.current = fresh as [number, number][]
        routeCoordsRef.current = fresh as [number, number][]
        console.log(`[DriverMap] live route ${fresh.length} points, drawing now`)
        lastRouteKey.current = ''
        tryDraw(false)
      } else {
        // FIXED: Do NOT retry, do NOT overwrite. Keep saved route, stop looping.
        console.warn(`[DriverMap] live route fallback (2 pts) - will NOT retry, keeping saved route`)
      }
    }).catch((e) => console.warn('[DriverMap] live route failed', e))
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getRouteKey(route)])

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    try {
      const start: [number, number] = isValidLocation(driverLocation) ? [Number(driverLocation[0]), Number(driverLocation[1])]
        : isValidLocation(center) ? [Number(center![0]), Number(center![1])]
        : [29.4689, -23.9045] as any
      const initial: [number, number] = [start[0], start[1]]
      setMapFailed(false)
      setMapFallbackReason('')
      const map = new maplibregl.Map({
        container: containerRef.current,
        style: getMapStyle(theme),
        center: initial,
        zoom: 16.5,
        attributionControl: false,
        maxBounds: MAX_BOUNDS,
        maxZoom: 17,
        minZoom: 10,
        fadeDuration: 0,
      })
      mapRef.current = map
      lastTheme.current = theme
      map.setPadding(getPadding())
      map.on('movestart', (e: any) => { if (e.originalEvent) onMapMoveRef.current?.() })
      const onLoad = () => {
        console.log('[DriverMap] map loaded, drawing pending route')
        tryDraw(false)
      }
      map.on('load', onLoad)
      map.on('style.load', () => {
        console.log('[DriverMap] style.load, re-drawing')
        lastRouteKey.current = ''
        tryDraw(false)
        if (markerRef.current && currentPos.current) markerRef.current.addTo(map)
      })
      map.on('styledata', () => {
        if (pendingDrawRef.current) tryDraw(false)
      })
      return () => { if (animRef.current) cancelAnimationFrame(animRef.current); try { map.remove() } catch {}; mapRef.current = null }
    } catch (e) {
      console.warn('Map initialization failed', e)
      setMapFallbackReason('The map could not start on this device.')
      setMapFailed(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (lastTheme.current === theme) return
    lastTheme.current = theme
    try {
      const centerNow = map.getCenter()
      const zoomNow = map.getZoom()
      const bearingNow = map.getBearing()
      map.setStyle(getMapStyle(theme))
      map.once('style.load', () => {
        map.setPadding(getPadding())
        map.jumpTo({ center: [centerNow.lng, centerNow.lat], zoom: zoomNow, bearing: bearingNow, padding: getPadding() })
        tryDraw(false)
        if (markerRef.current && currentPos.current) markerRef.current.addTo(map)
      })
    } catch (e) { console.error('[DriverMap] theme switch failed', e) }
  }, [theme])

  useEffect(() => {
    const key = getRouteKey(route)
    if (key === lastRouteKey.current) return
    lastRouteKey.current = key
    console.log('[DriverMap] route changed', key)
    if (!mapRef.current) { pendingDrawRef.current = true; return }
    const isNewRide = !hasFittedRef.current || key === 'none' || key === 'empty'
    if (key === 'none' || key === 'empty') hasFittedRef.current = false
    const shouldFit = isNewRide
    if (shouldFit) hasFittedRef.current = true
    tryDraw(shouldFit)
  }, [route, isDark, routeColor, routeDashed])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !isValidLocation(driverLocation)) return
    const now = Date.now()
    if (now - lastGPSAt.current < 1000) return
    // FIXED: Fix driver GPS order too — if GPS gives [lat, lng], snapToRoute would jump
    const rawFixed = fixSAOrder(Number(driverLocation[0]), Number(driverLocation[1]))
    const raw: [number, number] = [rawFixed[0], rawFixed[1]]
    const { snapped, heading } = snapToRoute(raw, routeCoordsRef.current)
    const offRoute = routeCoordsRef.current.length < 2 ? true : Math.hypot(raw[0] - snapped[0], raw[1] - snapped[1]) * 111000 > 40
    const lngLat: [number, number] = offRoute ? raw : snapped
    const useBearing = offRoute ? bearing : heading
    if (currentPos.current) {
      const dLat = (lngLat[1] - currentPos.current[1]) * 111000
      const dLng = (lngLat[0] - currentPos.current[0]) * 98000
      if (Math.hypot(dLat, dLng) < 5) return
    }
    lastGPSAt.current = now
    if (!markerRef.current) {
      const el = document.createElement('div')
      el.style.width = '48px'; el.style.height = '48px'; el.style.background = BLUE; el.style.borderRadius = '14px'; el.style.border = '3px solid white'; el.style.boxShadow = '0 6px 20px rgba(0,0,0,0.4)'; el.style.display = 'grid'; el.style.placeItems = 'center'; el.style.transform = `rotate(${useBearing}deg)`
      const arrow = document.createElement('div')
      arrow.textContent = '▲'
      arrow.style.color = 'white'
      arrow.style.fontSize = '22px'
      el.appendChild(arrow)
      markerElRef.current = el
      currentPos.current = lngLat; currentBearing.current = useBearing
      markerRef.current = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(lngLat).addTo(map)
      map.jumpTo({ center: lngLat, padding: getPadding() })
      return
    }
    const start = currentPos.current || lngLat
    const startB = currentBearing.current
    const startTime = performance.now()
    if (animRef.current) cancelAnimationFrame(animRef.current)
    const animate = (now2: number) => {
      const t = Math.min((now2 - startTime) / 600, 1)
      const eased = 1 - Math.pow(1 - t, 3)
      const lng = start[0] + (lngLat[0] - start[0]) * eased
      const lat = start[1] + (lngLat[1] - start[1]) * eased
      const b = lerpAngle(startB, useBearing, eased)
      currentPos.current = [lng, lat]; currentBearing.current = b
      markerRef.current?.setLngLat([lng, lat])
      if (markerElRef.current) markerElRef.current.style.transform = `rotate(${b}deg)`
      if (followRef.current) { try { map.jumpTo({ center: [lng, lat], padding: getPadding() }) } catch {} }
      if (t < 1) animRef.current = requestAnimationFrame(animate)
    }
    animRef.current = requestAnimationFrame(animate)
  }, [driverLocation, bearing])

  return (
    <div style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, width: '100%', background: isDark ? '#0e0e10' : '#F8F9FA', overflow: 'hidden' }}>
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
      {(mapFallbackReason || accuracy != null) && <div role="status" style={{ position: 'absolute', top: 8, left: 12, right: 72, zIndex: 2, padding: '8px 12px', borderRadius: 10, background: mapFallbackReason || (accuracy != null && accuracy > 100) ? '#FFF4CE' : '#E8F5E9', color: mapFallbackReason || (accuracy != null && accuracy > 100) ? '#663C00' : '#14532D', fontSize: 12, fontWeight: 700 }}>
        {mapFallbackReason || (accuracy != null ? `GPS accuracy ±${Math.round(accuracy)}m${accuracy > 100 ? '. Map is active; waiting for a more precise fix.' : ''}` : '')}
      </div>}
      <div style={{ position: 'absolute', top: 80, right: 12, zIndex: 500, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <button onClick={() => mapRef.current?.zoomIn()} style={{ width: 44, height: 44, borderRadius: 12, background: isDark ? '#1c1c1e' : '#ffffff', color: isDark ? 'white' : '#111111', border: `1px solid ${isDark ? '#333' : '#ddd'}`, fontSize: 22, fontWeight: 900, display: 'grid', placeItems: 'center', boxShadow: '0 4px 16px rgba(0,0,0,.14)' }}>+</button>
        <button onClick={() => mapRef.current?.zoomOut()} style={{ width: 44, height: 44, borderRadius: 12, background: isDark ? '#1c1c1e' : '#ffffff', color: isDark ? 'white' : '#111111', border: `1px solid ${isDark ? '#333' : '#ddd'}`, fontSize: 22, fontWeight: 900, display: 'grid', placeItems: 'center', boxShadow: '0 4px 16px rgba(0,0,0,.14)' }}>−</button>
      </div>
    </div>
  )
}