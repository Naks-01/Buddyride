import { useEffect, useRef, useState } from 'react'
import mapboxgl from 'mapbox-gl'
import 'mapbox-gl/dist/mapbox-gl.css'
import { parseRouteCoordinates } from '../lib/routePolyline'
import { getTomTomRouteWithNav } from '../lib/tomtom'

const BLUE = '#0066FF'
const MAX_BOUNDS: [[number, number], [number, number]] = [[26.5, -25.5], [32.5, -21.5]]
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
const norm = (a: number) => ((a % 360) + 360) % 360
function lerpAngle(a: number, b: number, t: number) {
  let d = (b - a) % 360
  if (d > 180) d -= 360
  if (d < -180) d += 360
  return norm(a + d * t)
}
function isValid(l?: [number, number] | null): l is [number, number] {
  return !!l && Number.isFinite(l[0]) && Number.isFinite(l[1]) && l[0] !== 0 && l[1] !== 0 && Math.abs(l[0]) <= 180 && Math.abs(l[1]) <= 90
}
function fixSA(a: number, b: number): [number, number] {
  if (a > 0 && a <= 40 && b < 0 && b >= -40) return [a, b]
  if (a < 0 && a >= -40 && b > 0 && b <= 40) return [b, a]
  return [a, b]
}
const toCoord = (c: any): [number, number] | null => {
  const x = Number(c?.[0]), y = Number(c?.[1])
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  const f = fixSA(x, y); return isValid(f) ? f : null
}
function extractCoords(route: any): [number, number][] {
  if (!route) return []
  try {
    const p = parseRouteCoordinates(route)
    if (p.length >= 2) return p.map(c => fixSA(+c[0], +c[1])).filter(isValid)
    const raw = route.geometry?.coordinates || route.coords || (Array.isArray(route) ? route : [])
    return raw.map(toCoord).filter(Boolean) as [number, number][]
  } catch { return [] }
}
function routeKeyOf(route: any) {
  const c = extractCoords(route)
  if (!c.length) return route ? 'empty' : 'none'
  const f = (x: [number, number]) => `${x[0].toFixed(4)},${x[1].toFixed(4)}`
  return `${c.length}|${f(c[0])}|${f(c[c.length - 1])}`
}
const distM = (a: [number, number], b: [number, number]) => Math.hypot((a[0] - b[0]) * 98000, (a[1] - b[1]) * 111000)

function snap(pos: [number, number], coords: [number, number][], from: number) {
  if (coords.length < 2) return { snapped: pos, heading: 0, idx: 0, dist: Infinity }
  const search = (s: number, e: number) => {
    let best = coords[s], bd = Infinity, bi = s
    for (let i = s; i <= e; i++) {
      const a = coords[i], b = coords[i + 1], dx = b[0] - a[0], dy = b[1] - a[1]
      const t = Math.max(0, Math.min(1, ((pos[0] - a[0]) * dx + (pos[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)))
      const p: [number, number] = [a[0] + dx * t, a[1] + dy * t], d = distM(p, pos)
      if (d < bd) { bd = d; best = p; bi = i }
    }
    return { best, bd, bi }
  }
  let r = search(Math.max(0, from - 5), Math.min(coords.length - 2, from + 150))
  if (r.bd > 80) r = search(0, coords.length - 2) // one full search, NO recursion
  let ahead = coords[Math.min(r.bi + 1, coords.length - 1)]
  for (let i = r.bi + 1; i < coords.length; i++) { ahead = coords[i]; if (distM(ahead, r.best) >= 25) break }
  return { snapped: r.best, heading: norm(Math.atan2(ahead[0] - r.best[0], ahead[1] - r.best[1]) * 180 / Math.PI), idx: r.bi, dist: r.bd }
}

function getToken() {
  const e: any = (import.meta as any)?.env || {}
  for (const c of [e.VITE_MAPBOX_ACCESS_TOKEN, e.VITE_MAPBOX_TOKEN, e.VITE_MAPBOX_PUBLIC_TOKEN, (window as any).__MAPBOX_TOKEN__])
    if (typeof c === 'string' && c.trim().replace(/^["']|["']$/g, '').startsWith('pk.')) return c.trim().replace(/^["']|["']$/g, '')
  return null
}

export function DriverMapboxMap({ center, driverLocation, accuracy, route, bearing, speedKmh = 0, followDriver = true, onMapMove, theme = 'light', routeColor = BLUE, routeDashed = false, bottomOffset = 0 }: Props) {
  const [err, setErr] = useState('')
  const [liveRoute, setLiveRoute] = useState<[number, number][] | null>(null)
  const mapRef = useRef<mapboxgl.Map | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const markerRef = useRef<mapboxgl.Marker | null>(null)
  const innerRef = useRef<HTMLDivElement | null>(null)
  const animRef = useRef(0)
  const posRef = useRef<[number, number] | null>(null)
  const bearingRef = useRef(0)
  const progressRef = useRef(0)
  const followRef = useRef(followDriver)
  const moveRef = useRef(onMapMove)
  const bottomRef = useRef(bottomOffset)
  const fetchedRef = useRef('')
  const isDark = theme === 'dark'
  const key = routeKeyOf(route)
  const coords = liveRoute && liveRoute.length >= 10 ? liveRoute : extractCoords(route)
  const coordsRef = useRef(coords); coordsRef.current = coords

  useEffect(() => { followRef.current = followDriver }, [followDriver])
  useEffect(() => { moveRef.current = onMapMove }, [onMapMove])
  useEffect(() => { bottomRef.current = bottomOffset }, [bottomOffset])
  const padding = () => ({ top: 56, bottom: bottomRef.current, left: 0, right: 0 } as any)

  const draw = () => {
    const map = mapRef.current; if (!map?.isStyleLoaded()) return
    const c = coordsRef.current
    if (c.length < 2) {
      if (map.getLayer('route')) map.removeLayer('route')
      if (map.getLayer('route-outline')) map.removeLayer('route-outline')
      if (map.getSource('route')) map.removeSource('route')
      if (map.getSource('route-outline')) map.removeSource('route-outline')
      return
    }
    const geo: any = { type: 'Feature', geometry: { type: 'LineString', coordinates: c }, properties: {} }
    if (!map.getSource('route')) {
      map.addSource('route-outline', { type: 'geojson', data: geo })
      map.addSource('route', { type: 'geojson', data: geo })
      map.addLayer({ id: 'route-outline', type: 'line', source: 'route-outline', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': isDark ? '#0e0e10' : 'white', 'line-width': 10 } })
      map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': routeColor || BLUE, 'line-width': 6 } })
    } else {
      ;(map.getSource('route') as any).setData(geo); (map.getSource('route-outline') as any).setData(geo)
      map.setPaintProperty('route', 'line-color', routeColor || BLUE)
    }
    try { map.setPaintProperty('route', 'line-dasharray', routeDashed ? [2, 1.5] as any : undefined as any) } catch {}
  }
  const drawRef = useRef(draw); drawRef.current = draw

  // Live TomTom route, once per destination
  useEffect(() => {
    const c = extractCoords(route)
    if (c.length < 2 || fetchedRef.current === key) return
    fetchedRef.current = key; progressRef.current = 0; setLiveRoute(null)
    const from = isValid(driverLocation) ? fixSA(driverLocation[0], driverLocation[1]) : c[0]
    let dead = false
    getTomTomRouteWithNav(from, c[c.length - 1]).then((r: any) => {
      if (dead) return
      const fresh = (r?.coords || r?.geometry?.coordinates || []).map(toCoord).filter(Boolean) as [number, number][]
      if (fresh.length >= 10) { progressRef.current = 0; setLiveRoute(fresh) }
    }).catch(e => console.warn('[DriverMap] live route failed', e))
    return () => { dead = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  useEffect(() => { drawRef.current() }, [liveRoute, key, isDark, routeColor, routeDashed])

  useEffect(() => {
    if (!boxRef.current || mapRef.current) return
    const token = getToken(); if (!token) { setErr('Mapbox token missing'); return }
    mapboxgl.accessToken = token
    const start = isValid(driverLocation) ? fixSA(driverLocation[0], driverLocation[1]) : isValid(center) ? fixSA(center![0], center![1]) : [29.4689, -23.9045] as [number, number]
    const map = new mapboxgl.Map({
      container: boxRef.current,
      style: isDark ? 'mapbox://styles/mapbox/navigation-night-v1' : 'mapbox://styles/mapbox/navigation-day-v1',
      center: start, zoom: 16.5, pitch: 45, attributionControl: false,
      maxBounds: MAX_BOUNDS as any, maxZoom: 17, minZoom: 10, fadeDuration: 0, dragRotate: false,
    })
    mapRef.current = map; map.setPadding(padding()); map.touchZoomRotate.disableRotation()
    map.on('movestart', (e: any) => { if (e.originalEvent) moveRef.current?.() })
    map.on('load', () => drawRef.current())
    map.on('style.load', () => drawRef.current())
    return () => { cancelAnimationFrame(animRef.current); map.remove(); mapRef.current = null; markerRef.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const themeRef = useRef(theme)
  useEffect(() => {
    const map = mapRef.current; if (!map || themeRef.current === theme) return; themeRef.current = theme
    map.setStyle(isDark ? 'mapbox://styles/mapbox/navigation-night-v1' : 'mapbox://styles/mapbox/navigation-day-v1')
    map.once('style.load', () => drawRef.current())
  }, [theme, isDark])

  // Re-center immediately when follow is turned back on
  useEffect(() => {
    const map = mapRef.current
    if (map && followDriver && posRef.current)
      map.jumpTo({ center: posRef.current as any, bearing: bearingRef.current, pitch: 45, padding: padding() })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followDriver])

  useEffect(() => {
    const map = mapRef.current; if (!map || !isValid(driverLocation)) return
    const raw = fixSA(+driverLocation[0], +driverLocation[1])
    const s = snap(raw, coordsRef.current, progressRef.current)
    const onRoute = coordsRef.current.length >= 2 && s.dist <= 40
    if (onRoute) progressRef.current = s.idx
    const target = onRoute ? s.snapped : raw
    // bearing 0 is valid (north). Only ignore it when stationary.
    const targetBearing = onRoute ? s.heading
      : (bearing != null && Number.isFinite(bearing) && speedKmh > 3 ? norm(bearing) : bearingRef.current)

    if (!markerRef.current) {
      const el = document.createElement('div'); el.style.width = '48px'; el.style.height = '48px'
      const inner = document.createElement('div')
      Object.assign(inner.style, { width: '100%', height: '100%', background: BLUE, borderRadius: '14px', border: '3px solid white', boxShadow: '0 6px 20px rgba(0,0,0,.4)', display: 'grid', placeItems: 'center' })
      inner.innerHTML = '<div style="color:white;font-size:22px;line-height:1">▲</div>'
      el.appendChild(inner); innerRef.current = inner
      posRef.current = target; bearingRef.current = targetBearing
      markerRef.current = new mapboxgl.Marker({ element: el, anchor: 'center', rotationAlignment: 'viewport', pitchAlignment: 'viewport' }).setLngLat(target as any).addTo(map)
      if (followRef.current) map.jumpTo({ center: target as any, bearing: targetBearing, pitch: 45, padding: padding() })
      return
    }
    const start = posRef.current || target, startB = bearingRef.current, t0 = performance.now()
    cancelAnimationFrame(animRef.current)
    const step = (now: number) => {
      const t = Math.min((now - t0) / 700, 1), e = 1 - Math.pow(1 - t, 3)
      const lng = start[0] + (target[0] - start[0]) * e
      const lat = start[1] + (target[1] - start[1]) * e
      const b = lerpAngle(startB, targetBearing, e)
      posRef.current = [lng, lat]; bearingRef.current = b
      markerRef.current?.setLngLat([lng, lat] as any)
      if (followRef.current) {
        if (innerRef.current) innerRef.current.style.transform = 'rotate(0deg)'
        map.jumpTo({ center: [lng, lat] as any, bearing: b, pitch: 45, padding: padding() })
      } else if (innerRef.current) {
        innerRef.current.style.transform = `rotate(${b - map.getBearing()}deg)`
      }
      if (t < 1) animRef.current = requestAnimationFrame(step)
    }
    animRef.current = requestAnimationFrame(step)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driverLocation, bearing, speedKmh])

  return (
    <div style={{ position: 'absolute', inset: 0, background: isDark ? '#0e0e10' : '#F8F9FA', overflow: 'hidden' }}>
      <div ref={boxRef} style={{ width: '100%', height: '100%' }} />
      {(err || accuracy != null) && (
        <div style={{ position: 'absolute', top: 8, left: 12, right: 72, zIndex: 2, padding: '8px 12px', borderRadius: 10, fontSize: 12, fontWeight: 700, background: err || (accuracy ?? 0) > 100 ? '#FFF4CE' : '#E8F5E9', color: err || (accuracy ?? 0) > 100 ? '#663C00' : '#14532D' }}>
          {err || `GPS accuracy ±${Math.round(accuracy!)}m`}
        </div>
      )}
      <div style={{ position: 'absolute', top: 80, right: 12, zIndex: 500, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <button onClick={() => mapRef.current?.zoomIn()} style={{ width: 44, height: 44, borderRadius: 12, fontSize: 22, fontWeight: 900, background: isDark ? '#1c1c1e' : '#fff', color: isDark ? '#fff' : '#111', border: '1px solid #ddd' }}>+</button>
        <button onClick={() => mapRef.current?.zoomOut()} style={{ width: 44, height: 44, borderRadius: 12, fontSize: 22, fontWeight: 900, background: isDark ? '#1c1c1e' : '#fff', color: isDark ? '#fff' : '#111', border: '1px solid #ddd' }}>−</button>
      </div>
    </div>
  )
}
export default DriverMapboxMap