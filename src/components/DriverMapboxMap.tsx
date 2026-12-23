import { useEffect, useRef, useState } from 'react'
import mapboxgl from 'mapbox-gl'
import 'mapbox-gl/dist/mapbox-gl.css'
import { parseRouteCoordinates } from '../lib/routePolyline'
import { getTomTomRouteWithNav } from '../lib/tomtom'

const BLUE = '#0066FF'
const MAX_BOUNDS: [[number, number], [number, number]] = [[26.5, -25.5], [32.5, -21.5]]

const BOLT_LIGHT_STYLE = 'mapbox://styles/mapbox/light-v11'
const BOLT_DARK_STYLE = 'mapbox://styles/mapbox/dark-v11'

type Props = {
  center?: [number, number] | null
  driverLocation?: [number, number]
  accuracy?: number | null
  route?: any
  bearing?: number
  speedKmh?: number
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
  const lng = Number(location[0]); const lat = Number(location[1])
  return Number.isFinite(lng) && Number.isFinite(lat) && lng >= -180 && lng <= 180 && lat >= -90 && lat <= 90 && lng !== 0 && lat !== 0
}
function fixSAOrder(a: number, b: number): [number, number] {
  if (a > 0 && a <= 40 && b < 0 && b >= -40) return [a, b]
  if (a < 0 && a >= -40 && b > 0 && b <= 40) return [b, a]
  return [a, b]
}
function toFixedCoord(c: any): [number, number] | null {
  const x = Number(c?.[0]); const y = Number(c?.[1])
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  const fixed = fixSAOrder(x, y)
  if (!isValidLocation(fixed)) return null
  return fixed
}
function fixRouteDirection(coords: [number, number][], ref?: [number, number] | null): [number, number][] {
  if (coords.length < 2 || !ref || !isValidLocation(ref)) return coords
  const d = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1])
  if (d(ref, coords[coords.length - 1]) < d(ref, coords[0])) return [...coords].reverse()
  return coords
}
function extractCoords(route: any): [number, number][] {
  if (!route) return []
  try {
    const parsed = parseRouteCoordinates(route)
    if (parsed.length >= 2) return parsed.map(c => fixSAOrder(Number(c[0]), Number(c[1]))).filter(c => isValidLocation(c))
    if (route.type === 'Feature' && route.geometry?.coordinates?.length) return route.geometry.coordinates.map((c: any) => toFixedCoord(c)).filter((c: any) => !!c) as [number, number][]
    if (route.geometry?.coordinates?.length) return route.geometry.coordinates.map((c: any) => toFixedCoord(c)).filter((c: any) => !!c) as [number, number][]
    if (route.coords?.length) return route.coords.map((c: any) => toFixedCoord(c)).filter((c: any) => !!c) as [number, number][]
    if (Array.isArray(route) && Array.isArray(route[0])) return route.map((c: any) => toFixedCoord(c)).filter((c: any) => !!c) as [number, number][]
    return parsed
  } catch { return [] }
}
function getRouteKey(route: any): string {
  if (!route) return 'none'
  const coords = extractCoords(route)
  if (!coords.length) return 'empty'
  const first = coords[0]; const last = coords[coords.length - 1]; const mid = coords[Math.floor(coords.length / 2)]
  const fmt = (c: [number, number]) => `${Number(c[0]).toFixed(4)},${Number(c[1]).toFixed(4)}`
  return `${coords.length}|${fmt(first)}|${fmt(mid)}|${fmt(last)}`
}
function snapToRoute(pos: [number, number], coords: [number, number][]): { snapped: [number, number], heading: number } {
  if (coords.length < 2) return { snapped: pos, heading: 0 }
  let best: [number, number] = coords[0]; let bestDist = Infinity; let bestIdx = 0
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i]; const b = coords[i + 1]
    const dx = b[0] - a[0]; const dy = b[1] - a[1]; const len2 = dx * dx + dy * dy || 1
    let t = ((pos[0] - a[0]) * dx + (pos[1] - a[1]) * dy) / len2
    t = Math.max(0, Math.min(1, t))
    const p: [number, number] = [a[0] + dx * t, a[1] + dy * t]
    const d = Math.hypot(p[0] - pos[0], p[1] - pos[1])
    if (d < bestDist) { bestDist = d; best = p; bestIdx = i }
  }
  const a = coords[bestIdx]; const b = coords[Math.min(bestIdx + 1, coords.length - 1)]
  let heading = Math.atan2(b[0] - a[0], b[1] - a[1]) * 180 / Math.PI
  if (heading < 0) heading += 360
  return { snapped: best, heading }
}

function applyBoltStyle(map: mapboxgl.Map, isDark: boolean) {
  try {
    const style = map.getStyle()
    if (!style || !style.layers) return
    style.layers.forEach((layer: any) => {
      const id = layer.id || ''
      // Only hide POI icons, NOT road labels - road labels stay readable like Bolt
      if (id.includes('poi') && !id.includes('road')) {
        try { map.setLayoutProperty(id, 'visibility', 'none') } catch {}
      }
      if (id === 'water') { try { map.setPaintProperty(id, 'fill-color', isDark ? '#1a2a3a' : '#CDE8F7') } catch {} }
      if (id.includes('park') || id.includes('green')) { try { map.setPaintProperty(id, 'fill-color', isDark ? '#1a2a1a' : '#DDF0D9') } catch {} }
      if (id.includes('road-label') || id.includes('street')) {
        try { map.setPaintProperty(id, 'text-color', isDark ? '#E5E7EB' : '#4B5563') } catch {}
      }
      if (id.includes('road') && id.includes('casing')) { try { map.setPaintProperty(id, 'line-color', isDark ? '#2a2a2a' : '#E5E7EB') } catch {} }
    })
  } catch {}
}
function ensureRouteLayers(map: mapboxgl.Map, geo: any, isDark: boolean, routeColor: string, routeDashed: boolean) {
  const routeId = 'route'; const outlineId = 'route-outline'; const effectiveColor = routeColor || BLUE
  if (!map.getSource(routeId)) {
    map.addSource(outlineId, { type: 'geojson', data: geo }); map.addSource(routeId, { type: 'geojson', data: geo })
    map.addLayer({ id: outlineId, type: 'line', source: outlineId, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': isDark ? '#0e0e10' : 'white', 'line-width': 12, 'line-opacity': 0.9 } })
    map.addLayer({ id: routeId, type: 'line', source: routeId, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': effectiveColor, 'line-width': 7, ...(routeDashed ? { 'line-dasharray': [2, 1.5] } : {}) } })
  } else {
    ;(map.getSource(routeId) as any).setData(geo); ;(map.getSource(outlineId) as any).setData(geo)
    try { map.setPaintProperty(routeId, 'line-color', effectiveColor); if (routeDashed) map.setPaintProperty(routeId, 'line-dasharray', [2, 1.5]); else { try { map.setPaintProperty(routeId, 'line-dasharray', undefined as any) } catch {} } } catch {}
  }
}
function drawRoute(map: mapboxgl.Map, route: any, isDark: boolean, routeColor: string, routeDashed: boolean, shouldFit: boolean): boolean {
  const routeId = 'route'; const outlineId = 'route-outline'
  const remove = () => { try { if (map.getLayer(routeId)) map.removeLayer(routeId); if (map.getLayer(outlineId)) map.removeLayer(outlineId); if (map.getSource(routeId)) map.removeSource(routeId); if (map.getSource(outlineId)) map.removeSource(outlineId) } catch {} }
  if (!route) { remove(); return true }
  const coords = extractCoords(route)
  if (coords.length < 2) { remove(); return true }
  const geo = { type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: {} } as any
  try {
    if (!map.getSource(routeId) || !map.getSource(outlineId)) { remove() }
    ensureRouteLayers(map, geo, isDark, routeColor, routeDashed)
    if (shouldFit) {
      const canvas = map.getCanvas()
      if (canvas.clientWidth > 100 && canvas.clientHeight > 100) {
        try { map.resize(); const bounds = new mapboxgl.LngLatBounds(); coords.forEach(c => bounds.extend(c as any)); map.fitBounds(bounds, { padding: { top: 72, bottom: 240, left: 36, right: 36 }, duration: 0, maxZoom: 16.5 }) } catch {}
      }
    }
    return true
  } catch { return false }
}
function getMapboxToken(): string | null {
  const env: any = (import.meta as any)?.env || {}
  const candidates = [env.VITE_MAPBOX_ACCESS_TOKEN, env.VITE_MAPBOX_TOKEN, env.VITE_MAPBOX_PUBLIC_TOKEN, (window as any).__MAPBOX_TOKEN__]
  for (const c of candidates) { if (typeof c === 'string') { const cleaned = c.trim().replace(/^["']|["']$/g, '').trim(); if (cleaned.startsWith('pk.')) return cleaned } }
  return null
}
export function DriverMapboxMap({ center, driverLocation, accuracy, route, bearing = 0, speedKmh = 0, followDriver = true, onMapMove, theme = 'light', routeColor = BLUE, routeDashed = false, bottomOffset = 0 }: Props) {
  const [mapFailed, setMapFailed] = useState(false)
  const [mapFallbackReason, setMapFallbackReason] = useState('')
  const mapRef = useRef<mapboxgl.Map | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const markerRef = useRef<mapboxgl.Marker | null>(null)
  const markerElRef = useRef<HTMLDivElement | null>(null)
  const markerArrowRef = useRef<HTMLDivElement | null>(null)
  const followRef = useRef(followDriver)
  const onMapMoveRef = useRef(onMapMove)
  const animRef = useRef<number | null>(null)
  const currentPos = useRef<[number, number] | null>(null)
  const currentBearing = useRef(0)
  const currentMapBearing = useRef(0)
  const routeRef = useRef(route)
  const routeCoordsRef = useRef<[number, number][]>([])
  const lastRouteKey = useRef('')
  const lastTheme = useRef(theme)
  const lastGPSAt = useRef(0)
  const isDark = theme === 'dark'
  const bottomOffsetRef = useRef(bottomOffset)
  const pendingDrawRef = useRef(false)
  const hasFittedRef = useRef(false)
  const liveRouteRef = useRef<[number, number][] | null>(null)
  const fetchedLiveKeyRef = useRef<string | null>(null)
  routeRef.current = route
  const rawCoords = !route ? [] : (liveRouteRef.current && liveRouteRef.current.length >= 10 ? liveRouteRef.current : extractCoords(route))
  routeCoordsRef.current = fixRouteDirection(rawCoords, driverLocation)
  useEffect(() => { followRef.current = followDriver }, [followDriver])
  useEffect(() => { onMapMoveRef.current = onMapMove }, [onMapMove])
  useEffect(() => { bottomOffsetRef.current = bottomOffset }, [bottomOffset])
  function getPadding() { return { top: 56, bottom: bottomOffsetRef.current, left: 0, right: 0 } as any }
  function clearRoute() {
    liveRouteRef.current = null
    fetchedLiveKeyRef.current = null
    routeCoordsRef.current = []
    lastRouteKey.current = 'none'
    hasFittedRef.current = false
    const map = mapRef.current
    if (map) {
      const ok = drawRoute(map, null, theme === 'dark', routeColor || BLUE, routeDashed, false)
      pendingDrawRef.current = !ok
      // FIX: When trip ends, reset map to North-up like Bolt - stops the spinning
      try { map.easeTo({ bearing: 0, pitch: 0, duration: 500 }) } catch {}
      currentMapBearing.current = 0
    }
  }
  function tryDraw(shouldFit: boolean) {
    const map = mapRef.current
    if (!map) { pendingDrawRef.current = true; return }
    if (!routeRef.current) {
      drawRoute(map, null, theme === 'dark', routeColor || BLUE, routeDashed, false)
      pendingDrawRef.current = false
      return
    }
    const routeToDraw = liveRouteRef.current && liveRouteRef.current.length >= 10 ? { type: 'Feature', geometry: { type: 'LineString', coordinates: liveRouteRef.current }, properties: {} } : routeRef.current
    const ok = drawRoute(map, routeToDraw, theme === 'dark', routeColor || BLUE, routeDashed, shouldFit)
    if (!ok) pendingDrawRef.current = true; else pendingDrawRef.current = false
  }
  useEffect(() => {
    if (!route) clearRoute()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route])
  useEffect(() => {
    const coords = extractCoords(route)
    if (coords.length < 2) return
    const key = getRouteKey(route)
    if (fetchedLiveKeyRef.current === key) return
    fetchedLiveKeyRef.current = key
    const fixedCoords = fixRouteDirection(coords, driverLocation)
    const dest = fixedCoords[fixedCoords.length - 1]
    const from: [number, number] = isValidLocation(driverLocation) ? [Number(driverLocation[0]), Number(driverLocation[1])] : fixedCoords[0]
    const to = dest
    if (!from || !to) return
    let cancelled = false
    getTomTomRouteWithNav(from, to).then((r: any) => {
      if (cancelled || !r) return
      if (!routeRef.current) return
      const fresh = r.coords || r.geometry?.coordinates || []
      const freshFixed = fresh.map((c: any) => toFixedCoord(c)).filter((c: any) => !!c) as [number, number][]
      const oriented = fixRouteDirection(freshFixed, from)
      if (oriented.length >= 10) { liveRouteRef.current = oriented; routeCoordsRef.current = oriented; lastRouteKey.current = ''; tryDraw(false) }
    }).catch((e) => console.warn('[DriverMap] live route failed', e))
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getRouteKey(route)])
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    try {
      const token = getMapboxToken()
      if (!token) throw new Error('Mapbox token missing')
      mapboxgl.accessToken = token
      const start: [number, number] = isValidLocation(driverLocation) ? [Number(driverLocation[0]), Number(driverLocation[1])] : isValidLocation(center) ? [Number(center![0]), Number(center![1])] : [29.4689, -23.9045] as any
      setMapFailed(false); setMapFallbackReason('')
      const map = new mapboxgl.Map({ container: containerRef.current, style: theme === 'dark' ? BOLT_DARK_STYLE : BOLT_LIGHT_STYLE, center: start, zoom: 15.5, pitch: 0, bearing: 0, attributionControl: false, maxBounds: MAX_BOUNDS as any, maxZoom: 17, minZoom: 10, fadeDuration: 0 })
      mapRef.current = map; lastTheme.current = theme; map.setPadding(getPadding())
      map.on('movestart', (e: any) => { if (e.originalEvent) onMapMoveRef.current?.() })
      map.on('load', () => { applyBoltStyle(map, theme === 'dark'); tryDraw(false) })
      map.on('style.load', () => { applyBoltStyle(map, theme === 'dark'); lastRouteKey.current = ''; tryDraw(false); if (markerRef.current && currentPos.current) markerRef.current.addTo(map) })
      map.on('styledata', () => { if (pendingDrawRef.current) tryDraw(false) })
      return () => { if (animRef.current) cancelAnimationFrame(animRef.current); try { map.remove() } catch {}; mapRef.current = null }
    } catch (e) { console.warn('Map initialization failed', e); setMapFallbackReason(e instanceof Error ? e.message : 'The map could not start on this device.'); setMapFailed(true) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    const map = mapRef.current; if (!map) return; if (lastTheme.current === theme) return; lastTheme.current = theme
    try {
      const centerNow = map.getCenter(); const zoomNow = map.getZoom(); const bearingNow = map.getBearing()
      map.setStyle(theme === 'dark' ? BOLT_DARK_STYLE : BOLT_LIGHT_STYLE)
      map.once('style.load', () => { applyBoltStyle(map, theme === 'dark'); map.setPadding(getPadding()); map.jumpTo({ center: [centerNow.lng, centerNow.lat], zoom: zoomNow, bearing: bearingNow, pitch: route ? 45 : 0, padding: getPadding() }); tryDraw(false); if (markerRef.current && currentPos.current) markerRef.current.addTo(map) })
    } catch (e) { console.error('[DriverMap] theme switch failed', e) }
  }, [theme])
  useEffect(() => {
    const key = getRouteKey(route)
    if (key === 'none' || key === 'empty') {
      if (lastRouteKey.current !== 'none') clearRoute()
      return
    }
    if (key === lastRouteKey.current) return; lastRouteKey.current = key
    if (!mapRef.current) { pendingDrawRef.current = true; return }
    const isNewRide = !hasFittedRef.current
    if (isNewRide) hasFittedRef.current = true
    tryDraw(isNewRide)
  }, [route, isDark, routeColor, routeDashed])
  useEffect(() => {
    const map = mapRef.current; if (!map || !isValidLocation(driverLocation)) return
    const now = Date.now()
    const hasRoute = Boolean(routeRef.current) && routeCoordsRef.current.length >= 2
    // FIX: When idle (no trip), throttle to 2s - stops 1s jitter. On trip, 1s.
    const throttleMs = hasRoute ? 1000 : 2000
    if (now - lastGPSAt.current < throttleMs) return
    const rawFixed = fixSAOrder(Number(driverLocation[0]), Number(driverLocation[1])); const raw: [number, number] = [rawFixed[0], rawFixed[1]]
    // FIX: No route = don't snap. Snap was jumping the icon when parked.
    const { snapped, heading } = hasRoute ? snapToRoute(raw, routeCoordsRef.current) : { snapped: raw, heading: currentBearing.current }
    const offRoute = !hasRoute ? true : Math.hypot(raw[0] - snapped[0], raw[1] - snapped[1]) * 111000 > 40
    const lngLat: [number, number] = offRoute ? raw : snapped
    // FIX: Bearing dead-zone. Ignore turns < 20deg when idle, < 10deg on trip. This stops spinning.
    let useBearing = hasRoute && !offRoute ? heading : (bearing !== 0 ? bearing : currentBearing.current)
    let bearingDiff = Math.abs(useBearing - currentBearing.current)
    if (bearingDiff > 180) bearingDiff = 360 - bearingDiff
    if (!hasRoute || bearingDiff < 20) useBearing = currentBearing.current
    // FIX: Ignore GPS jitter under 10m. Was 5m - too sensitive, caused shake.
    if (currentPos.current) { const dLat = (lngLat[1] - currentPos.current[1]) * 111000; const dLng = (lngLat[0] - currentPos.current[0]) * 98000; if (Math.hypot(dLat, dLng) < 10) return }
    // FIX: If GPS accuracy is bad, don't move the car at all
    if (accuracy != null && accuracy > 80 && !hasRoute) return
    lastGPSAt.current = now
    if (!markerRef.current) {
      const el = document.createElement('div')
      el.style.width = '52px'; el.style.height = '52px'; el.style.background = 'white'; el.style.borderRadius = '50%'; el.style.border = '2px solid white'; el.style.boxShadow = '0 6px 20px rgba(0,0,0,0.35)'; el.style.display = 'grid'; el.style.placeItems = 'center'
      const inner = document.createElement('div'); inner.style.width = '36px'; inner.style.height = '36px'; inner.style.background = BLUE; inner.style.borderRadius = '50%'; inner.style.display = 'grid'; inner.style.placeItems = 'center'
      const arrow = document.createElement('div'); arrow.textContent = '▲'; arrow.style.color = 'white'; arrow.style.fontSize = '16px'; arrow.style.transform = 'translateY(-1px)'; arrow.style.transition = 'transform 0.3s'
      inner.appendChild(arrow); el.appendChild(inner); markerElRef.current = el; markerArrowRef.current = arrow
      currentPos.current = lngLat; currentBearing.current = useBearing; currentMapBearing.current = hasRoute ? useBearing : 0
      // FIX: viewport alignment - arrow stays upright, map doesn't spin the icon. Was 'map' which spun the icon.
      markerRef.current = new mapboxgl.Marker({ element: el, anchor: 'center', rotationAlignment: 'viewport', pitchAlignment: 'viewport' }).setLngLat(lngLat as any).addTo(map)
      // FIX: Idle = North-up, no bearing. Trip = follow bearing.
      map.jumpTo({ center: lngLat as any, bearing: hasRoute ? useBearing : 0, pitch: hasRoute ? 45 : 0, padding: getPadding() }); return
    }
    const start = currentPos.current || lngLat; const startB = currentBearing.current; const startMapB = currentMapBearing.current; const startTime = performance.now()
    if (animRef.current) cancelAnimationFrame(animRef.current)
    const animate = (now2: number) => {
      const t = Math.min((now2 - startTime) / 600, 1); const eased = 1 - Math.pow(1 - t, 3)
      const lng = start[0] + (lngLat[0] - start[0]) * eased; const lat = start[1] + (lngLat[1] - start[1]) * eased; const b = lerpAngle(startB, useBearing, eased)
      currentPos.current = [lng, lat]; currentBearing.current = b; markerRef.current?.setLngLat([lng, lat] as any)
      // FIX: Rotate ONLY the arrow, not the whole marker. Was rotating whole marker to 0deg + map rotating = spin.
      if (markerArrowRef.current) markerArrowRef.current.style.transform = `translateY(-1px) rotate(${hasRoute ? b : 0}deg)`
      if (markerElRef.current) markerElRef.current.style.transform = `rotate(0deg)`
      if (followRef.current && hasRoute) {
        try { const mapB = lerpAngle(startMapB, useBearing, eased); currentMapBearing.current = mapB; map.jumpTo({ center: [lng, lat] as any, bearing: mapB, pitch: 45, padding: getPadding() }) } catch {}
      } else if (followRef.current) {
        // FIX: Idle - keep map North-up, just re-center smoothly, don't rotate
        try { map.easeTo({ center: [lng, lat] as any, bearing: 0, pitch: 0, duration: 300 }) } catch {}
        currentMapBearing.current = 0
      }
      if (t < 1) animRef.current = requestAnimationFrame(animate)
    }
    animRef.current = requestAnimationFrame(animate)
  }, [driverLocation, bearing, speedKmh])
  return (
    <div style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, width: '100%', background: isDark ? '#0e0e10' : '#F2F3F5', overflow: 'hidden' }}>
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
      {(mapFallbackReason || accuracy != null) && <div role="status" style={{ position: 'absolute', top: 8, left: 12, right: 72, zIndex: 2, padding: '8px 12px', borderRadius: 10, background: mapFallbackReason || (accuracy != null && accuracy > 100) ? '#FFF4CE' : '#E8F5E9', color: mapFallbackReason || (accuracy != null && accuracy > 100) ? '#663C00' : '#14532D', fontSize: 12, fontWeight: 700 }}>{mapFallbackReason || (accuracy != null ? `GPS accuracy ±${Math.round(accuracy)}m${accuracy > 100 ? '. Map is active; waiting for a more precise fix.' : ''}` : '')}</div>}
      <div style={{ position: 'absolute', right: 12, bottom: 220, zIndex: 500, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <button onClick={() => mapRef.current?.zoomIn()} style={{ width: 44, height: 44, borderRadius: '50%', background: '#ffffff', color: '#111111', border: 'none', fontSize: 22, fontWeight: 400, display: 'grid', placeItems: 'center', boxShadow: '0 4px 16px rgba(0,0,0,.15)' }}>+</button>
        <button onClick={() => mapRef.current?.zoomOut()} style={{ width: 44, height: 44, borderRadius: '50%', background: '#ffffff', color: '#111111', border: 'none', fontSize: 22, fontWeight: 400, display: 'grid', placeItems: 'center', boxShadow: '0 4px 16px rgba(0,0,0,.15)' }}>−</button>
        <button onClick={() => { const m = mapRef.current; if (m && currentPos.current) m.easeTo({ center: currentPos.current as any, zoom: 16, bearing: currentBearing.current }) }} style={{ width: 44, height: 44, borderRadius: '50%', background: '#ffffff', color: '#111111', border: 'none', fontSize: 18, display: 'grid', placeItems: 'center', boxShadow: '0 4px 16px rgba(0,0,0,.15)' }}>◎</button>
      </div>
    </div>
  )
}